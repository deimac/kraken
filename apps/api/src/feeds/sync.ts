import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { campaignFeeds, campaigns, media, type CardData } from '../db/schema';
import { inspectFile, type UploadLimits, type UploadOk } from '../media/upload';
import type { TvOptimizer } from '../media/tv-optimize';
import type { LocalStorage } from '../storage/local';
import { parseFeed, type FeedPiece } from './contract';

export interface SyncDeps {
  db: Db;
  storage: LocalStorage;
  limits: Pick<UploadLimits, 'maxImageBytes' | 'maxVideoBytes'>;
  fetch: typeof fetch;
  tvOptimizer?: TvOptimizer;
  now?: () => Date;
}

export interface SyncResult {
  created: number;
  updated: number;
  removed: number;
  failed: number;
}

const FEED_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 120_000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
/** A run that crashed releases its claim after this long. */
const LOCK_MS = 10 * 60_000;
const DEFAULT_SECONDS = { image: 10, card: 12 } as const;

type Row = typeof media.$inferSelect;

class SyncError extends Error {}

/** Messages shown to the admin (pt-BR). */
const FAIL = {
  unreachable: 'Não foi possível acessar o feed.',
  refused: (status: number) => (status === 401 || status === 403 ? 'O feed recusou a chave.' : `O feed respondeu com erro ${status}.`),
  tooBig: 'O feed é grande demais.',
  notJson: 'O feed não é um JSON válido.',
  invalid: (detail: string) => `Formato do feed inválido (${detail}).`,
};

async function readFeed(deps: SyncDeps, url: string, key: string): Promise<unknown> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      headers: { 'x-feed-key': key, accept: 'application/json' },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  } catch {
    throw new SyncError(FAIL.unreachable);
  }
  if (!res.ok) throw new SyncError(FAIL.refused(res.status));
  const text = await res.text().catch(() => {
    throw new SyncError(FAIL.unreachable);
  });
  if (text.length > MAX_FEED_BYTES) throw new SyncError(FAIL.tooBig);
  try {
    return JSON.parse(text);
  } catch {
    throw new SyncError(FAIL.notJson);
  }
}

/** Downloads a file of the feed and checks it like an upload. */
async function download(deps: SyncDeps, url: string, expect: 'image' | 'video'): Promise<UploadOk | string> {
  const max = expect === 'video' ? deps.limits.maxVideoBytes : deps.limits.maxImageBytes;
  const tmpPath = deps.storage.tmpPath();
  try {
    const res = await deps.fetch(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
    if (!res.ok || !res.body) return `arquivo indisponível (${res.status})`;
    if (Number(res.headers.get('content-length') ?? 0) > max) return 'arquivo grande demais';
    const hash = createHash('sha256');
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > max) return cb(new Error('too_large'));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), counter, createWriteStream(tmpPath));
    const file = await inspectFile(tmpPath, hash.digest('hex'), deps.limits);
    if (!file.ok) return file.error === 'file_too_large' ? 'arquivo grande demais' : 'formato não aceito';
    if (file.mediaType !== expect) {
      await rm(tmpPath, { force: true });
      return expect === 'image' ? 'não é uma imagem' : 'não é um vídeo MP4';
    }
    return file;
  } catch (err) {
    await rm(tmpPath, { force: true });
    return (err as Error).message === 'too_large' ? 'arquivo grande demais' : 'falha ao baixar o arquivo';
  }
}

function cardData(p: FeedPiece): CardData {
  const c = p.card!;
  return {
    template: c.template, title: c.title, subtitle: c.subtitle, lines: c.lines, price: c.price,
    badge: c.badge, qrUrl: c.qrUrl, footer: c.footer,
    badges: c.badges, corner: c.corner, heading: c.heading, facts: c.facts, meta: c.meta, note: c.note,
    contacts: c.contacts, qrLabel: c.qrLabel,
  };
}

/** Equal JSON values, whatever the key order (jsonb reorders keys). */
export function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, norm(x)]))
        : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const pieceName = (p: FeedPiece, n: number) =>
  p.type === 'card' ? p.card!.title.slice(0, 120) : `${p.type === 'video' ? 'Vídeo' : 'Imagem'} ${String(n).padStart(2, '0')}`;

/**
 * Brings a network campaign's pieces in line with its feed: new and changed pieces are downloaded through the same
 * checks as an upload, pieces gone from the feed are removed, and every piece gets its block and position. A piece
 * that fails keeps its previous version on air. Two runs never overlap (claim on the feed row).
 */
export async function syncFeed(deps: SyncDeps, campaignId: string): Promise<SyncResult | 'busy' | 'no_feed'> {
  const now = deps.now?.() ?? new Date();
  const { db } = deps;
  const [feed] = await db
    .update(campaignFeeds)
    .set({ lockedUntil: new Date(now.getTime() + LOCK_MS) })
    .where(and(eq(campaignFeeds.campaignId, campaignId), or(isNull(campaignFeeds.lockedUntil), lt(campaignFeeds.lockedUntil, now))))
    .returning();
  if (!feed) {
    const [exists] = await db.select({ id: campaignFeeds.campaignId }).from(campaignFeeds).where(eq(campaignFeeds.campaignId, campaignId));
    return exists ? 'busy' : 'no_feed';
  }
  const result: SyncResult = { created: 0, updated: 0, removed: 0, failed: 0 };
  const problems: string[] = [];
  const finish = (lastError: string | null) =>
    db
      .update(campaignFeeds)
      .set({ lastSyncAt: now, lastStatus: lastError ? 'error' : 'ok', lastError, lockedUntil: null })
      .where(eq(campaignFeeds.campaignId, campaignId));

  try {
    const parsed = parseFeed(await readFeed(deps, feed.url, feed.feedKey));
    if (!parsed.ok) throw new SyncError(FAIL.invalid(parsed.error));

    const existing = await db.select().from(media).where(and(eq(media.campaignId, campaignId), isNotNull(media.externalId)));
    const byExternal = new Map(existing.map((m) => [m.externalId!, m]));
    const status = feed.autoApprove ? 'approved' : 'pending_review';
    const seen = new Set<string>();
    let position = 0;
    const counts = { image: 0, video: 0 };

    for (const block of parsed.feed.blocks) {
      for (const piece of block.pieces) {
        position += 1;
        seen.add(piece.id);
        if (piece.type !== 'card') counts[piece.type] += 1;
        const old = byExternal.get(piece.id);
        const placement = { blockKey: block.id, position };
        // A card also changes when its layout data changes on Kraken's side (e.g. new fields), with the same version.
        const sameCard = piece.type !== 'card' || sameJson(old?.cardData, cardData(piece));
        if (old && old.status !== 'removed' && old.externalUpdatedAt === piece.updatedAt && old.mediaType === piece.type && sameCard) {
          if (old.blockKey !== block.id || old.position !== position) {
            await db.update(media).set(placement).where(eq(media.id, old.id));
          }
          continue;
        }
        const outcome = await storePiece(deps, campaignId, piece, old, { ...placement, status, name: pieceName(piece, counts[piece.type === 'video' ? 'video' : 'image']) });
        if ('error' in outcome) {
          result.failed += 1;
          problems.push(`${piece.type === 'card' ? piece.card!.title : piece.id}: ${outcome.error}`);
          // The previous version keeps its place in the sequence.
          if (old && old.status !== 'removed') await db.update(media).set(placement).where(eq(media.id, old.id));
          continue;
        }
        if (old) result.updated += 1;
        else result.created += 1;
        if (piece.type === 'video') deps.tvOptimizer?.enqueue(outcome.id);
      }
    }

    for (const m of existing) {
      if (seen.has(m.externalId!) || m.status === 'removed') continue;
      await db.update(media).set({ status: 'removed' }).where(eq(media.id, m.id));
      result.removed += 1;
    }
    if (result.created || result.updated || result.removed) {
      await db.update(campaigns).set({ updatedAt: now }).where(eq(campaigns.id, campaignId));
    }
    await finish(
      problems.length ? `${problems.length === 1 ? '1 peça' : `${problems.length} peças`} com falha: ${problems.slice(0, 3).join('; ')}` : null,
    );
    return result;
  } catch (err) {
    await finish(err instanceof SyncError ? err.message : 'Falha inesperada ao sincronizar.');
    if (err instanceof SyncError) return result;
    throw err;
  }
}

/** Creates or replaces one piece; returns its media id, or why it failed. */
async function storePiece(
  deps: SyncDeps,
  campaignId: string,
  piece: FeedPiece,
  old: Row | undefined,
  opts: { blockKey: string; position: number; status: 'approved' | 'pending_review'; name: string },
): Promise<{ id: string } | { error: string }> {
  const { db, storage } = deps;
  const fileUrl = piece.type === 'card' ? piece.card!.image : piece.url!;
  let file: UploadOk | null = null;
  if (fileUrl) {
    const got = await download(deps, fileUrl, piece.type === 'video' ? 'video' : 'image');
    if (typeof got === 'string') return { error: got };
    file = got;
  }
  const id = old?.id ?? randomUUID();
  // Same file as before: keep the stored copy (and the TV-optimized one).
  const sameFile = !!file && !!old?.storageKey && old.sha256 === file.sha256 && old.mediaType === piece.type;
  let storageKey: string | null = old?.storageKey ?? null;
  if (file && sameFile) {
    await rm(file.tmpPath, { force: true });
  } else if (file) {
    storageKey = `network/${campaignId}/${randomUUID()}.${file.ext}`;
    await storage.saveFrom(file.tmpPath, storageKey);
  } else {
    storageKey = null;
  }
  const card = piece.type === 'card' ? cardData(piece) : null;
  const values = {
    mediaType: piece.type,
    storageKey,
    mime: file?.mime ?? (sameFile ? old!.mime : 'application/json'),
    sizeBytes: file?.sizeBytes ?? 0,
    sha256: file?.sha256 ?? createHash('sha256').update(JSON.stringify(card)).digest('hex'),
    durationMs: piece.type === 'video' ? file!.durationMs : null,
    displaySeconds: piece.type === 'video' ? null : piece.seconds ?? DEFAULT_SECONDS[piece.type],
    cardData: card,
    status: opts.status,
    reviewReason: null,
    originalName: opts.name,
    externalId: piece.id,
    externalUpdatedAt: piece.updatedAt,
    blockKey: opts.blockKey,
    position: opts.position,
    ...(sameFile ? {} : { tvKey: null, posterKey: null, tvError: null }),
  };
  try {
    if (old) await db.update(media).set(values).where(eq(media.id, old.id));
    else await db.insert(media).values({ id, partnerId: null, campaignId, ...values });
  } catch (err) {
    if (storageKey && storageKey !== old?.storageKey) await storage.remove(storageKey);
    throw err;
  }
  // Old files stay on disk only while something still points at them; plays keep the media row, not the file.
  if (old?.storageKey && old.storageKey !== storageKey) await storage.remove(old.storageKey);
  if (old?.tvKey && !sameFile) await storage.remove(old.tvKey);
  if (old?.posterKey && !sameFile) await storage.remove(old.posterKey);
  return { id };
}

/** Network campaigns with a feed that are still running. */
export async function dueFeeds(db: Db): Promise<string[]> {
  const rows = await db
    .select({ id: campaignFeeds.campaignId })
    .from(campaignFeeds)
    .innerJoin(campaigns, eq(campaigns.id, campaignFeeds.campaignId))
    .where(and(eq(campaigns.kind, 'network'), ne(campaigns.status, 'cancelled')));
  return rows.map((r) => r.id);
}

const EVERY_MS = 10 * 60_000;

/** Syncs every running feed now and then every 10 minutes; returns stop(). A failed run is logged and never stops the API. */
export function startFeedSync(log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void }, deps: SyncDeps): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const id of await dueFeeds(deps.db)) {
        const result = await syncFeed(deps, id).catch((err: unknown) => {
          log.error({ err: err instanceof Error ? err.message : 'unknown', campaignId: id }, 'feed sync failed');
          return null;
        });
        if (result && typeof result === 'object' && (result.created || result.updated || result.removed || result.failed)) {
          log.info({ campaignId: id, result }, 'feed sync');
        }
      }
    } catch (err) {
      log.error({ err: err instanceof Error ? err.message : 'unknown' }, 'feed sync failed');
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
