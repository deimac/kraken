import { TransactionRollbackError, and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import { logEvent, transition, withStatus } from '../campaigns/routes';
import type { Db } from '../db/client';
import { FREQUENCY_LEVELS, campaignFeeds, campaignPartners, campaigns, media, partners } from '../db/schema';
import { parse } from '../http/validation';
import { syncFeed, type SyncDeps } from './sync';

const IdParams = z.object({ id: z.uuid() });
const PieceParams = z.object({ id: z.uuid(), pieceId: z.uuid() });
const DateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const Fields = z.object({
  name: z.string().trim().min(1).max(120),
  frequencyLevel: z.enum(FREQUENCY_LEVELS),
  startsAt: DateTime,
  endsAt: DateTime,
  partnerIds: z.array(z.uuid()).max(1000),
});
const Create = Fields.strict();
const Update = Fields.partial().strict();
const FeedBody = z
  .object({
    url: z.url({ protocol: /^https?$/ }).max(2000),
    key: z.string().trim().min(8).max(500).optional(),
    autoApprove: z.boolean(),
  })
  .strict();

type Campaign = typeof campaigns.$inferSelect;

/**
 * Network campaigns: Kraken's own content (e.g. an advertiser's external feed) on the partners the admin chose.
 * Only the admin sees them; partners never do.
 */
export const networkRoutes: FastifyPluginAsync<{ db: Db; sync?: Omit<SyncDeps, 'db'> }> = async (app, { db, sync }) => {
  app.addHook('preHandler', requireRole('admin'));

  const load = async (id: string) =>
    (await db.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.kind, 'network'))))[0];

  async function present(list: Campaign[]) {
    const ids = list.map((c) => c.id);
    if (!ids.length) return [];
    const [links, feeds, pieces, counts] = await Promise.all([
      db.select().from(campaignPartners).where(inArray(campaignPartners.campaignId, ids)),
      db.select().from(campaignFeeds).where(inArray(campaignFeeds.campaignId, ids)),
      db
        .select({
          id: media.id, campaignId: media.campaignId, mediaType: media.mediaType, status: media.status,
          displaySeconds: media.displaySeconds, durationMs: media.durationMs, originalName: media.originalName,
          blockKey: media.blockKey, position: media.position, card: media.cardData,
        })
        .from(media)
        .where(and(inArray(media.campaignId, ids), ne(media.status, 'removed')))
        .orderBy(sql`${media.position} asc nulls last`, asc(media.createdAt)),
      db
        .select({ campaignId: media.campaignId, n: sql<number>`count(*)::int` })
        .from(media)
        .where(and(inArray(media.campaignId, ids), ne(media.status, 'removed'), sql`${media.externalId} is not null`))
        .groupBy(media.campaignId),
    ]);
    return list.map((c) => {
      const f = feeds.find((x) => x.campaignId === c.id);
      return {
        ...withStatus(c),
        partnerIds: links.filter((l) => l.campaignId === c.id).map((l) => l.partnerId),
        feed: f
          ? {
              url: f.url,
              keyHint: `…${f.feedKey.slice(-4)}`,
              autoApprove: f.autoApprove,
              lastSyncAt: f.lastSyncAt,
              lastStatus: f.lastStatus,
              lastError: f.lastError,
              itemsCount: counts.find((x) => x.campaignId === c.id)?.n ?? 0,
            }
          : null,
        pieces: pieces.filter((p) => p.campaignId === c.id).map(({ campaignId, ...p }) => (void campaignId, p)),
      };
    });
  }
  const one = async (id: string) => (await present([(await load(id))!]))[0]!;

  /** Only existing partners; the choice replaces the previous one. */
  async function setPartners(tx: Parameters<Parameters<Db['transaction']>[0]>[0], campaignId: string, partnerIds: string[]) {
    const unique = [...new Set(partnerIds)];
    const found = unique.length ? await tx.select({ id: partners.id }).from(partners).where(inArray(partners.id, unique)) : [];
    if (found.length !== unique.length) return false;
    await tx.delete(campaignPartners).where(eq(campaignPartners.campaignId, campaignId));
    if (unique.length) await tx.insert(campaignPartners).values(unique.map((partnerId) => ({ campaignId, partnerId })));
    return true;
  }

  app.get('/api/admin/network', async () => {
    const list = await db.select().from(campaigns).where(eq(campaigns.kind, 'network')).orderBy(desc(campaigns.createdAt));
    return { campaigns: await present(list) };
  });

  app.post('/api/admin/network', async (req, reply) => {
    const body = parse(Create, req.body, reply);
    if (!body) return reply;
    if (body.endsAt <= body.startsAt) return reply.code(400).send({ error: 'invalid_period' });
    const { partnerIds, ...fields } = body;
    const id = await db.transaction(async (tx) => {
      const [c] = await tx.insert(campaigns).values({ ...fields, kind: 'network', status: 'active' }).returning();
      if (!(await setPartners(tx, c!.id, partnerIds))) {
        tx.rollback();
      }
      await logEvent(tx, { campaignId: c!.id, action: 'created', actorUserId: req.user!.id });
      return c!.id;
    }).catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return null;
      throw err;
    });
    if (!id) return reply.code(400).send({ error: 'invalid_partner' });
    return reply.code(201).send({ campaign: await one(id) });
  });

  app.patch('/api/admin/network/:id', async (req, reply) => {
    const params = parse(IdParams, req.params, reply);
    if (!params) return reply;
    const body = parse(Update, req.body, reply);
    if (!body) return reply;
    const c = await load(params.id);
    if (!c) return reply.code(404).send({ error: 'not_found' });
    if (c.status === 'cancelled') return reply.code(409).send({ error: 'invalid_state' });
    const { partnerIds, ...fields } = body;
    if ((fields.endsAt ?? c.endsAt) <= (fields.startsAt ?? c.startsAt)) return reply.code(400).send({ error: 'invalid_period' });
    const ok = await db
      .transaction(async (tx) => {
        if (Object.keys(fields).length) await tx.update(campaigns).set({ ...fields, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
        if (partnerIds && !(await setPartners(tx, c.id, partnerIds))) tx.rollback();
        return true;
      })
      .catch((err: unknown) => {
        if (err instanceof TransactionRollbackError) return false;
        throw err;
      });
    if (!ok) return reply.code(400).send({ error: 'invalid_partner' });
    return { campaign: await one(c.id) };
  });

  const moves = {
    pause: { from: ['active'], to: 'paused', action: 'paused' },
    resume: { from: ['paused'], to: 'active', action: 'resumed' },
    cancel: { from: ['active', 'paused'], to: 'cancelled', action: 'cancelled' },
  } as const;
  for (const [path, move] of Object.entries(moves)) {
    app.post(`/api/admin/network/:id/${path}`, async (req, reply) => {
      const params = parse(IdParams, req.params, reply);
      if (!params) return reply;
      if (!(await load(params.id))) return reply.code(404).send({ error: 'not_found' });
      const done = await transition(db, { id: params.id, from: [...move.from], to: move.to, action: move.action, actorUserId: req.user!.id });
      if (!done) return reply.code(409).send({ error: 'invalid_state' });
      return { campaign: await one(params.id) };
    });
  }

  app.put('/api/admin/network/:id/feed', async (req, reply) => {
    const params = parse(IdParams, req.params, reply);
    if (!params) return reply;
    const body = parse(FeedBody, req.body, reply);
    if (!body) return reply;
    const c = await load(params.id);
    if (!c) return reply.code(404).send({ error: 'not_found' });
    const [current] = await db.select().from(campaignFeeds).where(eq(campaignFeeds.campaignId, c.id));
    if (!current && !body.key) return reply.code(400).send({ error: 'feed_key_required' });
    const values = { url: body.url, autoApprove: body.autoApprove, ...(body.key ? { feedKey: body.key } : {}) };
    if (current) await db.update(campaignFeeds).set(values).where(eq(campaignFeeds.campaignId, c.id));
    else await db.insert(campaignFeeds).values({ campaignId: c.id, url: body.url, autoApprove: body.autoApprove, feedKey: body.key! });
    return { campaign: await one(c.id) };
  });

  app.delete('/api/admin/network/:id/feed', async (req, reply) => {
    const params = parse(IdParams, req.params, reply);
    if (!params) return reply;
    const c = await load(params.id);
    if (!c) return reply.code(404).send({ error: 'not_found' });
    await db.transaction(async (tx) => {
      await tx.delete(campaignFeeds).where(eq(campaignFeeds.campaignId, c.id));
      await tx
        .update(media)
        .set({ status: 'removed' })
        .where(and(eq(media.campaignId, c.id), sql`${media.externalId} is not null`, ne(media.status, 'removed')));
    });
    return { campaign: await one(c.id) };
  });

  app.post('/api/admin/network/:id/feed/sync', async (req, reply) => {
    const params = parse(IdParams, req.params, reply);
    if (!params) return reply;
    const c = await load(params.id);
    if (!c) return reply.code(404).send({ error: 'not_found' });
    if (!sync) return reply.code(503).send({ error: 'storage_unavailable' });
    const result = await syncFeed({ ...sync, db }, c.id);
    if (result === 'no_feed') return reply.code(409).send({ error: 'no_feed' });
    if (result === 'busy') return reply.code(409).send({ error: 'sync_running' });
    return { result, campaign: await one(c.id) };
  });

  for (const [path, to] of [['approve', 'approved'], ['reject', 'rejected']] as const) {
    app.post(`/api/admin/network/:id/pieces/:pieceId/${path}`, async (req, reply) => {
      const params = parse(PieceParams, req.params, reply);
      if (!params) return reply;
      if (!(await load(params.id))) return reply.code(404).send({ error: 'not_found' });
      const [piece] = await db
        .update(media)
        .set({ status: to })
        .where(and(eq(media.id, params.pieceId), eq(media.campaignId, params.id), eq(media.status, 'pending_review')))
        .returning({ id: media.id });
      if (!piece) return reply.code(409).send({ error: 'invalid_state' });
      await logEvent(db, {
        campaignId: params.id, mediaId: piece.id, actorUserId: req.user!.id, action: to === 'approved' ? 'piece_approved' : 'piece_rejected',
      });
      return { campaign: await one(params.id) };
    });
  }
};
