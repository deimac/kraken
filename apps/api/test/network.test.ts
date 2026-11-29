import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { campaignFeeds, campaigns, media, partners, plays } from '../src/db/schema';
import { createTestApp, seed } from './helpers/app';
import { loginTv } from './helpers/fixtures';
import { PNG_BYTES, buildMp4 } from './helpers/mp4';

const KEY = 'chave-secreta-1234';
const T1 = '2026-11-24T10:00:00Z';
const T2 = '2026-11-25T10:00:00Z';

// ---- fake web: the feed JSON (needs the x-feed-key header) and the files it points to --------------------------------
interface Reply { status?: number; body?: Buffer | string }
let web = new Map<string, () => Reply>();
let calls: { url: string; key: string | null }[] = [];
const fakeFetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
  const url = String(input);
  const key = new Headers(init?.headers).get('x-feed-key');
  calls.push({ url, key });
  const handler = web.get(url);
  if (!handler) return new Response('nope', { status: 404 });
  if (url.endsWith('.json') && key !== KEY) return new Response('forbidden', { status: 401 });
  const r = handler();
  return new Response(r.body ?? '', { status: r.status ?? 200 });
}) as unknown as typeof fetch;

let seq = 0;
const FILES = { png: 'https://x.test/capa.png', png2: 'https://x.test/foto.png', video: 'https://x.test/v.mp4' };
const serveFiles = () => {
  web.set(FILES.png, () => ({ body: PNG_BYTES }));
  web.set(FILES.png2, () => ({ body: Buffer.concat([PNG_BYTES, Buffer.from([9])]) }));
  web.set(FILES.video, () => ({ body: buildMp4() }));
};

const offer = (o: object = {}) => ({
  template: 'offer', image: FILES.png, title: 'Natal te espera', subtitle: 'Natal · 5 noites', lines: ['Saindo de São Paulo'],
  price: { label: 'Total para 2 pessoas', value: 'R$ 2.592,00', installments: 'ou 10x de R$ 259,20 sem juros' },
  badge: 'Aéreo', qrUrl: 'https://site.test/pacote/26', footer: 'Código #26', ...o,
});
const contact = {
  template: 'contact', image: null, title: 'Xplore', subtitle: 'Fale com a gente', lines: ['(11) 99213-8303'],
  price: null, badge: null, qrUrl: 'https://wa.me/5511992138303', footer: null,
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
/** p1 card with image (8s), p2 card without image | p3 video | p4 image, p5 image 20s. */
const baseFeed = (): Json => ({
  version: 1,
  blocks: [
    { id: 'b1', updatedAt: T1, pieces: [
      { id: 'p1', updatedAt: T1, type: 'card', seconds: 8, card: offer() },
      { id: 'p2', updatedAt: T1, type: 'card', card: contact },
    ] },
    { id: 'b2', updatedAt: T1, pieces: [{ id: 'p3', updatedAt: T1, type: 'video', url: FILES.video }] },
    { id: 'b3', updatedAt: T1, pieces: [
      { id: 'p4', updatedAt: T1, type: 'image', url: FILES.png2 },
      { id: 'p5', updatedAt: T1, type: 'image', url: FILES.png, seconds: 20 },
    ] },
  ],
});
const pieceOf = (f: Json, id: string): Json => f.blocks.flatMap((b: Json) => b.pieces).find((p: Json) => p.id === id);

let t: Awaited<ReturnType<typeof createTestApp>>;
let s: Awaited<ReturnType<typeof seed>>;
let tvA: string;
let tvB: string;

const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, cookie?: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload: payload as object });
const admin = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => req(method, `/api/admin/network${url}`, s.admin, payload);

const period = { startsAt: '2026-01-01T00:00:00Z', endsAt: '2030-01-01T00:00:00Z' };
async function create(partnerIds: string[], name = `Rede ${++seq}`) {
  const res = await admin('POST', '', { name, frequencyLevel: 'medium', ...period, partnerIds });
  expect(res.statusCode).toBe(201);
  return res.json().campaign as Json;
}
/** A network campaign for `partnerIds` with a feed already configured at its own URL (the feed JSON is `feed`). */
async function withFeed(partnerIds: string[], feed: Json | (() => Json) = baseFeed(), autoApprove = true) {
  const c = await create(partnerIds);
  const url = `https://feed.test/${c.id}.json`;
  web.set(url, () => ({ body: JSON.stringify(typeof feed === 'function' ? feed() : feed) }));
  const res = await admin('PUT', `/${c.id}/feed`, { url, key: KEY, autoApprove });
  expect(res.statusCode).toBe(200);
  return { id: c.id as string, url };
}
const sync = (id: string) => admin('POST', `/${id}/feed/sync`);
const rowsOf = (campaignId: string) => t.db.select().from(media).where(eq(media.campaignId, campaignId));
const feedRow = async (id: string) => (await t.db.select().from(campaignFeeds).where(eq(campaignFeeds.campaignId, id)))[0]!;
const manifest = async (tv: string, campaignId: string) =>
  ((await req('GET', '/api/player/manifest', tv)).json().items as Json[]).filter((i) => i.campaignId === campaignId);

beforeAll(async () => {
  t = await createTestApp({ fetch: fakeFetch });
  s = await seed(t.app, t.db);
  await req('PUT', '/api/partner/player-account', s.gerenteA, { password: 'senha-tv-123' });
  await req('PUT', '/api/partner/player-account', s.gerenteB, { password: 'senha-tv-456' });
  tvA = await loginTv(t.app, 'tv@parceiro-a', 'senha-tv-123');
  tvB = await loginTv(t.app, 'tv@parceiro-b', 'senha-tv-456');
});
afterAll(() => t.close());
beforeEach(async () => {
  web = new Map();
  calls = [];
  serveFiles();
  await t.db.update(partners).set({ showInstitutional: false });
});

describe('admin routes', () => {
  it('are admin only', async () => {
    expect((await req('GET', '/api/admin/network', s.gerenteA)).statusCode).toBe(403);
    expect((await req('POST', '/api/admin/network', s.gerenteA, { name: 'x', frequencyLevel: 'low', ...period, partnerIds: [] })).statusCode).toBe(403);
    expect((await req('POST', `/api/admin/network/${randomUUID()}/feed/sync`, s.gerenteA)).statusCode).toBe(403);
    expect((await req('GET', '/api/admin/network')).statusCode).toBe(401);
    expect((await req('GET', '/api/admin/network', tvA)).statusCode).toBe(401);
  });

  it('creates with partners and lists', async () => {
    const c = await create([s.partnerA.id, s.partnerB.id], 'Natal');
    expect(c).toMatchObject({ name: 'Natal', status: 'active', effectiveStatus: 'active', frequencyLevel: 'medium', feed: null, pieces: [] });
    expect([...c.partnerIds].sort()).toEqual([s.partnerA.id, s.partnerB.id].sort());
    const list = (await admin('GET', '')).json().campaigns as Json[];
    expect(list.find((x) => x.id === c.id)).toBeTruthy();
    const [row] = await t.db.select().from(campaigns).where(eq(campaigns.id, c.id));
    expect(row).toMatchObject({ kind: 'network', partnerId: null });
  });

  it('refuses an unknown partner without leaving a campaign behind', async () => {
    const before = ((await admin('GET', '')).json().campaigns as Json[]).length;
    const res = await admin('POST', '', { name: 'Ghost', frequencyLevel: 'low', ...period, partnerIds: [s.partnerA.id, randomUUID()] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_partner' });
    expect(((await admin('GET', '')).json().campaigns as Json[]).length).toBe(before);
  });

  it('validates the period and the body', async () => {
    const bad = await admin('POST', '', { name: 'x', frequencyLevel: 'low', startsAt: period.endsAt, endsAt: period.startsAt, partnerIds: [] });
    expect(bad.json()).toEqual({ error: 'invalid_period' });
    expect((await admin('POST', '', { name: 'x', frequencyLevel: 'low', startsAt: period.startsAt, endsAt: period.startsAt, partnerIds: [] })).statusCode).toBe(400);
    expect((await admin('POST', '', { name: '', frequencyLevel: 'low', ...period, partnerIds: [] })).statusCode).toBe(400);
    expect((await admin('POST', '', { name: 'x', frequencyLevel: 'nope', ...period, partnerIds: [] })).statusCode).toBe(400);
    expect((await admin('POST', '', { name: 'x', frequencyLevel: 'low', ...period, partnerIds: ['abc'] })).statusCode).toBe(400);
    const c = await create([]);
    expect((await admin('PATCH', `/${c.id}`, { endsAt: '2025-01-01T00:00:00Z' })).json()).toEqual({ error: 'invalid_period' });
  });

  it('patches fields and replaces partners', async () => {
    const c = await create([s.partnerA.id]);
    const res = await admin('PATCH', `/${c.id}`, { name: 'Novo nome', frequencyLevel: 'high', partnerIds: [s.partnerB.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().campaign).toMatchObject({ name: 'Novo nome', frequencyLevel: 'high', partnerIds: [s.partnerB.id] });
    const bad = await admin('PATCH', `/${c.id}`, { partnerIds: [randomUUID()] });
    expect(bad.json()).toEqual({ error: 'invalid_partner' });
    expect(((await admin('GET', '')).json().campaigns as Json[]).find((x) => x.id === c.id)!.partnerIds).toEqual([s.partnerB.id]);
    expect((await admin('PATCH', `/${randomUUID()}`, { name: 'x' })).statusCode).toBe(404);
    expect((await admin('PATCH', `/${c.id}`, { kind: 'house' })).statusCode).toBe(400);
  });

  it('only manages network campaigns', async () => {
    const inst = (await req('POST', '/api/admin/campaigns', s.admin, { name: 'Inst', frequencyLevel: 'low', ...period })).json().campaign.id;
    expect((await admin('PATCH', `/${inst}`, { name: 'x' })).statusCode).toBe(404);
    expect((await admin('POST', `/${inst}/pause`)).statusCode).toBe(404);
    expect(((await admin('GET', '')).json().campaigns as Json[]).some((x) => x.id === inst)).toBe(false);
  });

  it('pauses, resumes and cancels', async () => {
    const c = await create([s.partnerA.id]);
    expect((await admin('POST', `/${c.id}/resume`)).statusCode).toBe(409);
    expect((await admin('POST', `/${c.id}/pause`)).json().campaign).toMatchObject({ status: 'paused', effectiveStatus: 'paused' });
    expect((await admin('POST', `/${c.id}/pause`)).json()).toEqual({ error: 'invalid_state' });
    expect((await admin('POST', `/${c.id}/resume`)).json().campaign.status).toBe('active');
    expect((await admin('POST', `/${c.id}/cancel`)).json().campaign.status).toBe('cancelled');
    expect((await admin('POST', `/${c.id}/pause`)).statusCode).toBe(409);
    expect((await admin('POST', `/${c.id}/resume`)).statusCode).toBe(409);
    expect((await admin('POST', `/${c.id}/cancel`)).statusCode).toBe(409);
    expect((await admin('PATCH', `/${c.id}`, { name: 'x' })).statusCode).toBe(409);
    expect((await admin('POST', `/${randomUUID()}/pause`)).statusCode).toBe(404);
  });
});

describe('feed configuration', () => {
  it('needs a key the first time, shows only a hint and keeps the key when omitted', async () => {
    const c = await create([s.partnerA.id]);
    const url = 'https://feed.test/x.json';
    const none = await admin('PUT', `/${c.id}/feed`, { url, autoApprove: true });
    expect(none.statusCode).toBe(400);
    expect(none.json()).toEqual({ error: 'feed_key_required' });
    expect((await admin('PUT', `/${c.id}/feed`, { url: 'ftp://x/y', key: KEY, autoApprove: true })).statusCode).toBe(400);
    expect((await admin('PUT', `/${c.id}/feed`, { url, key: 'curta', autoApprove: true })).statusCode).toBe(400);

    const ok = await admin('PUT', `/${c.id}/feed`, { url, key: KEY, autoApprove: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().campaign.feed).toEqual({
      url, keyHint: '…1234', autoApprove: true, lastSyncAt: null, lastStatus: null, lastError: null, itemsCount: 0,
    });
    expect(ok.body).not.toContain(KEY);

    const again = await admin('PUT', `/${c.id}/feed`, { url: 'https://feed.test/y.json', autoApprove: false });
    expect(again.json().campaign.feed).toMatchObject({ url: 'https://feed.test/y.json', autoApprove: false, keyHint: '…1234' });
    expect((await feedRow(c.id)).feedKey).toBe(KEY);
    expect((await admin('GET', '')).body).not.toContain(KEY);

    const swapped = await admin('PUT', `/${c.id}/feed`, { url, key: 'outra-chave-9999', autoApprove: false });
    expect(swapped.json().campaign.feed.keyHint).toBe('…9999');
    expect(swapped.body).not.toContain('outra-chave');
  });

  it('removes the feed and its pieces on DELETE', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    const own = await t.db.insert(media).values({
      partnerId: null, campaignId: f.id, storageKey: 'k/manual', mediaType: 'image', mime: 'image/png', sizeBytes: 1, sha256: 'z', displaySeconds: 10,
    }).returning();
    const res = await admin('DELETE', `/${f.id}/feed`);
    expect(res.statusCode).toBe(200);
    expect(res.json().campaign.feed).toBeNull();
    expect(res.json().campaign.pieces.map((p: Json) => p.id)).toEqual([own[0]!.id]); // not from the feed: untouched
    const rows = await rowsOf(f.id);
    expect(rows.filter((r) => r.externalId).every((r) => r.status === 'removed')).toBe(true);
    expect(rows.filter((r) => r.externalId)).toHaveLength(5);
    expect((await admin('POST', `/${f.id}/feed/sync`)).json()).toEqual({ error: 'no_feed' });
  });

  it('answers 409 no_feed when syncing without a feed', async () => {
    const c = await create([s.partnerA.id]);
    const res = await sync(c.id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'no_feed' });
    expect((await sync(randomUUID())).statusCode).toBe(404);
  });
});

describe('feed sync', () => {
  it('creates every piece with block, position and default seconds, in feed order', async () => {
    const f = await withFeed([s.partnerA.id]);
    const res = await sync(f.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toEqual({ created: 5, updated: 0, removed: 0, failed: 0 });
    // the feed was read with the key; files were fetched without it
    expect(calls.find((c) => c.url === f.url)!.key).toBe(KEY);
    const camp = res.json().campaign as Json;
    expect(camp.feed).toMatchObject({ lastStatus: 'ok', lastError: null, itemsCount: 5 });
    expect(camp.feed.lastSyncAt).toBeTruthy();
    expect(camp.pieces.map((p: Json) => [p.mediaType, p.blockKey, p.position, p.displaySeconds, p.status])).toEqual([
      ['card', 'b1', 1, 8, 'approved'],
      ['card', 'b1', 2, 12, 'approved'],
      ['video', 'b2', 3, null, 'approved'],
      ['image', 'b3', 4, 10, 'approved'],
      ['image', 'b3', 5, 20, 'approved'],
    ]);
    expect(camp.pieces[0]).toMatchObject({ originalName: 'Natal te espera', card: { template: 'offer', title: 'Natal te espera', price: { value: 'R$ 2.592,00' } } });
    expect(camp.pieces[2].durationMs).toBe(5000);
    expect(camp.pieces[3].card).toBeNull();
    const rows = await rowsOf(f.id);
    const byExt = new Map(rows.map((r) => [r.externalId, r]));
    expect(byExt.get('p1')!.storageKey).toMatch(/^network\//); // card with picture keeps the file
    expect(byExt.get('p2')!.storageKey).toBeNull(); // card without picture
    expect(byExt.get('p1')!.partnerId).toBeNull();
    expect(byExt.get('p3')!.mime).toBe('video/mp4');
  });

  it('a second identical sync changes nothing', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    const before = (await rowsOf(f.id)).sort((a, b) => a.id.localeCompare(b.id));
    const res = await sync(f.id);
    expect(res.json().result).toEqual({ created: 0, updated: 0, removed: 0, failed: 0 });
    expect((await rowsOf(f.id)).sort((a, b) => a.id.localeCompare(b.id))).toEqual(before);
  });

  it('a changed updatedAt updates only that piece', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    const before = new Map((await rowsOf(f.id)).map((r) => [r.externalId, r]));
    pieceOf(feed, 'p2').updatedAt = T2;
    pieceOf(feed, 'p2').card = { ...contact, title: 'Xplore Viagens' };
    const res = await sync(f.id);
    expect(res.json().result).toEqual({ created: 0, updated: 1, removed: 0, failed: 0 });
    const after = new Map((await rowsOf(f.id)).map((r) => [r.externalId, r]));
    expect(after.get('p2')).toMatchObject({ id: before.get('p2')!.id, externalUpdatedAt: T2, originalName: 'Xplore Viagens' });
    for (const id of ['p1', 'p3', 'p4', 'p5']) expect(after.get(id), id).toEqual(before.get(id));
  });

  it('keeps the stored file when a piece changes but its file does not', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    const before = (await rowsOf(f.id)).find((r) => r.externalId === 'p1')!;
    pieceOf(feed, 'p1').updatedAt = T2;
    pieceOf(feed, 'p1').card = offer({ title: 'Outro título' });
    await sync(f.id);
    const after = (await rowsOf(f.id)).find((r) => r.externalId === 'p1')!;
    expect(after.storageKey).toBe(before.storageKey);
    expect(after.cardData).toMatchObject({ title: 'Outro título' });
  });

  it('updates a card whose layout data changed under the same version', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    pieceOf(feed, 'p1').card = offer({ corner: 'Saindo de São Paulo', facts: [{ icon: 'building', text: 'Porto Suites' }] });
    const res = await sync(f.id);
    expect(res.json().result).toEqual({ created: 0, updated: 1, removed: 0, failed: 0 });
    const after = (await rowsOf(f.id)).find((r) => r.externalId === 'p1')!;
    expect(after.cardData).toMatchObject({ corner: 'Saindo de São Paulo', facts: [{ icon: 'building', text: 'Porto Suites' }] });
    expect((await sync(f.id)).json().result.updated).toBe(0);
  });

  it('follows reordering of blocks without touching the pieces', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    feed.blocks.reverse();
    const res = await sync(f.id);
    expect(res.json().result).toEqual({ created: 0, updated: 0, removed: 0, failed: 0 });
    expect(res.json().campaign.pieces.map((p: Json) => p.blockKey)).toEqual(['b3', 'b3', 'b2', 'b1', 'b1']);
  });

  it('removes what left the feed and revives it when it comes back', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    const p2 = pieceOf(feed, 'p2');
    const id = (await rowsOf(f.id)).find((r) => r.externalId === 'p2')!.id;
    feed.blocks[0].pieces = feed.blocks[0].pieces.filter((p: Json) => p.id !== 'p2');
    const gone = await sync(f.id);
    expect(gone.json().result).toEqual({ created: 0, updated: 0, removed: 1, failed: 0 });
    expect(gone.json().campaign.pieces.map((p: Json) => p.id)).not.toContain(id);
    expect(gone.json().campaign.feed.itemsCount).toBe(4);
    expect((await rowsOf(f.id)).find((r) => r.id === id)!.status).toBe('removed');
    expect((await sync(f.id)).json().result.removed).toBe(0); // not counted twice

    feed.blocks[0].pieces.push(p2);
    const back = await sync(f.id);
    expect(back.json().result).toMatchObject({ removed: 0, failed: 0 });
    expect(back.json().result.created + back.json().result.updated).toBe(1);
    const row = (await rowsOf(f.id)).find((r) => r.externalId === 'p2')!;
    expect(row).toMatchObject({ id, status: 'approved', blockKey: 'b1' });
    expect(back.json().campaign.feed.itemsCount).toBe(5);
  });

  it('a file that fails counts as failed, keeps the previous version and records the error', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    const before = (await rowsOf(f.id)).find((r) => r.externalId === 'p1')!;
    pieceOf(feed, 'p1').updatedAt = T2;
    pieceOf(feed, 'p1').card = offer({ image: 'https://x.test/sumiu.png', title: 'Novo' });
    // 404
    const res = await sync(f.id);
    expect(res.json().result).toEqual({ created: 0, updated: 0, removed: 0, failed: 1 });
    expect(res.json().campaign.feed).toMatchObject({ lastStatus: 'error', itemsCount: 5 });
    expect(res.json().campaign.feed.lastError).toContain('Novo');
    let after = (await rowsOf(f.id)).find((r) => r.externalId === 'p1')!;
    expect(after).toMatchObject({ externalUpdatedAt: T1, storageKey: before.storageKey, status: 'approved', originalName: 'Natal te espera' });
    expect(after.cardData).toEqual(before.cardData);
    expect((await feedRow(f.id)).lastStatus).toBe('error');

    // wrong type: an MP4 where an image should be, and an image where a video should be
    web.set('https://x.test/sumiu.png', () => ({ body: buildMp4() }));
    pieceOf(feed, 'p3').updatedAt = T2;
    pieceOf(feed, 'p3').url = FILES.png;
    const typed = await sync(f.id);
    expect(typed.json().result).toEqual({ created: 0, updated: 0, removed: 0, failed: 2 });
    after = (await rowsOf(f.id)).find((r) => r.externalId === 'p3')!;
    expect(after).toMatchObject({ mediaType: 'video', externalUpdatedAt: T1, status: 'approved' });

    // and garbage bytes
    web.set(FILES.png, () => ({ body: Buffer.from('not an image at all') }));
    pieceOf(feed, 'p5').updatedAt = T2;
    pieceOf(feed, 'p5').url = 'https://x.test/lixo.png';
    web.set('https://x.test/lixo.png', () => ({ body: Buffer.from('not an image at all') }));
    expect((await sync(f.id)).json().result.failed).toBe(3);

    // it recovers once the files are fine
    web.set('https://x.test/sumiu.png', () => ({ body: PNG_BYTES }));
    web.set('https://x.test/lixo.png', () => ({ body: PNG_BYTES }));
    web.set(FILES.png, () => ({ body: PNG_BYTES }));
    pieceOf(feed, 'p3').url = FILES.video;
    const fixed = await sync(f.id);
    expect(fixed.json().result).toEqual({ created: 0, updated: 3, removed: 0, failed: 0 });
    expect(fixed.json().campaign.feed).toMatchObject({ lastStatus: 'ok', lastError: null });
  });

  it('a new piece whose file fails is not created', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    feed.blocks[1].pieces[0].url = 'https://x.test/missing.mp4';
    const res = await sync(f.id);
    expect(res.json().result).toEqual({ created: 4, updated: 0, removed: 0, failed: 1 });
    expect((await rowsOf(f.id)).map((r) => r.externalId).sort()).toEqual(['p1', 'p2', 'p4', 'p5']);
    expect(res.json().campaign.feed.lastStatus).toBe('error');
  });

  it('a refused key (401) is an error and removes nothing', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    await admin('PUT', `/${f.id}/feed`, { url: f.url, key: 'chave-errada-0000', autoApprove: true });
    const res = await sync(f.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toEqual({ created: 0, updated: 0, removed: 0, failed: 0 });
    expect(res.json().campaign.feed).toMatchObject({ lastStatus: 'error', itemsCount: 5 });
    expect(res.json().campaign.feed.lastError).toContain('chave');
    expect((await rowsOf(f.id)).filter((r) => r.status === 'approved')).toHaveLength(5);
    // the claim is released: syncing again does not answer "busy"
    expect((await sync(f.id)).statusCode).toBe(200);
  });

  it('an unreachable, non-JSON or invalid feed is an error and removes nothing', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    web.set(f.url, () => ({ body: '<html>' }));
    let res = await sync(f.id);
    expect(res.json().campaign.feed).toMatchObject({ lastStatus: 'error' });
    web.set(f.url, () => ({ body: JSON.stringify({ version: 2, blocks: [] }) }));
    res = await sync(f.id);
    expect(res.json().campaign.feed.lastStatus).toBe('error');
    expect(res.json().campaign.feed.lastError).toContain('inválido');
    web.set(f.url, () => ({ status: 500 }));
    res = await sync(f.id);
    expect(res.json().campaign.feed.lastStatus).toBe('error');
    web.delete(f.url);
    res = await sync(f.id);
    expect(res.json().campaign.feed.lastStatus).toBe('error');
    expect(res.json().campaign.pieces).toHaveLength(5);
    expect((await rowsOf(f.id)).every((r) => r.status === 'approved')).toBe(true);
  });

  it('with autoApprove off pieces wait for review; approve and reject work', async () => {
    const f = await withFeed([s.partnerA.id], baseFeed(), false);
    const res = await sync(f.id);
    const pieces = res.json().campaign.pieces as Json[];
    expect(pieces.every((p) => p.status === 'pending_review')).toBe(true);
    expect(await manifest(tvA, f.id)).toEqual([]);

    const first = pieces[0]!;
    const second = pieces[1]!;
    const ok = await admin('POST', `/${f.id}/pieces/${first.id}/approve`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().campaign.pieces.find((p: Json) => p.id === first.id).status).toBe('approved');
    const no = await admin('POST', `/${f.id}/pieces/${second.id}/reject`);
    expect(no.json().campaign.pieces.find((p: Json) => p.id === second.id).status).toBe('rejected');
    expect((await admin('POST', `/${f.id}/pieces/${first.id}/approve`)).json()).toEqual({ error: 'invalid_state' });
    expect((await admin('POST', `/${f.id}/pieces/${second.id}/approve`)).statusCode).toBe(409);
    expect((await admin('POST', `/${f.id}/pieces/${randomUUID()}/approve`)).statusCode).toBe(409);
    expect((await admin('POST', `/${randomUUID()}/pieces/${first.id}/approve`)).statusCode).toBe(404);
    expect((await req('POST', `/api/admin/network/${f.id}/pieces/${first.id}/reject`, s.gerenteA)).statusCode).toBe(403);
    expect((await manifest(tvA, f.id)).map((i) => i.media.id)).toEqual([first.id]);

    // a later sync does not undo the review of unchanged pieces
    await sync(f.id);
    const rows = await rowsOf(f.id);
    expect(rows.find((r) => r.id === second.id)!.status).toBe('rejected');
    expect(rows.find((r) => r.id === first.id)!.status).toBe('approved');
  });

  it('runs on the 10-minute list only for running network campaigns with a feed', async () => {
    const { dueFeeds } = await import('../src/feeds/sync');
    const f = await withFeed([s.partnerA.id]);
    const g = await withFeed([s.partnerA.id]);
    await admin('POST', `/${g.id}/cancel`);
    await create([s.partnerA.id]); // no feed
    const due = await dueFeeds(t.db);
    expect(due).toContain(f.id);
    expect(due).not.toContain(g.id);
  });
});

describe('eligibility and manifest', () => {
  it('sends the blocks, in order, to the chosen partner only', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    const items = await manifest(tvA, f.id);
    expect(items.map((i) => [i.media.mediaType, i.block, i.kind, i.order])).toEqual([
      ['card', 'b1', 'network', 'sequence'],
      ['card', 'b1', 'network', 'sequence'],
      ['video', 'b2', 'network', 'sequence'],
      ['image', 'b3', 'network', 'sequence'],
      ['image', 'b3', 'network', 'sequence'],
    ]);
    expect(items[0]!).toMatchObject({
      frequencyLevel: 'medium',
      media: {
        mediaType: 'card', displaySeconds: 8, mime: expect.any(String),
        card: {
          template: 'offer', hasImage: true, title: 'Natal te espera', subtitle: 'Natal · 5 noites', lines: ['Saindo de São Paulo'],
          price: { label: 'Total para 2 pessoas', value: 'R$ 2.592,00', installments: 'ou 10x de R$ 259,20 sem juros' },
          badge: 'Aéreo', qrUrl: 'https://site.test/pacote/26', footer: 'Código #26',
        },
      },
    });
    expect(items[0]!.media.url).toBe(`/api/media/${items[0]!.media.id}`);
    expect(items[1]!.media).toMatchObject({ displaySeconds: 12, card: { template: 'contact', hasImage: false, price: null, badge: null } });
    expect(items[2]!.media).toMatchObject({ mediaType: 'video', durationMs: 5000 });
    expect(items[2]!.media.card).toBeUndefined();
    expect(await manifest(tvB, f.id)).toEqual([]);
  });

  it('reaches the chosen partner even with showInstitutional off, and not an unchosen one with it on', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    await t.db.update(partners).set({ showInstitutional: false }).where(eq(partners.id, s.partnerA.id));
    await t.db.update(partners).set({ showInstitutional: true }).where(eq(partners.id, s.partnerB.id));
    expect(await manifest(tvA, f.id)).toHaveLength(5);
    expect(await manifest(tvB, f.id)).toHaveLength(0);
  });

  it('follows the partner choice, the status and the period', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    await admin('PATCH', `/${f.id}`, { partnerIds: [s.partnerB.id] });
    expect(await manifest(tvA, f.id)).toHaveLength(0);
    expect(await manifest(tvB, f.id)).toHaveLength(5);
    await admin('PATCH', `/${f.id}`, { partnerIds: [s.partnerA.id, s.partnerB.id] });
    expect(await manifest(tvA, f.id)).toHaveLength(5);
    expect(await manifest(tvB, f.id)).toHaveLength(5);

    await admin('POST', `/${f.id}/pause`);
    expect(await manifest(tvA, f.id)).toHaveLength(0);
    await admin('POST', `/${f.id}/resume`);
    expect(await manifest(tvA, f.id)).toHaveLength(5);

    await admin('PATCH', `/${f.id}`, { startsAt: '2029-01-01T00:00:00Z', endsAt: '2030-01-01T00:00:00Z' });
    expect(await manifest(tvA, f.id)).toHaveLength(0); // not started
    await admin('PATCH', `/${f.id}`, { startsAt: '2020-01-01T00:00:00Z', endsAt: '2021-01-01T00:00:00Z' });
    expect(await manifest(tvA, f.id)).toHaveLength(0); // ended
    await admin('PATCH', `/${f.id}`, { startsAt: '2026-01-01T00:00:00Z', endsAt: '2030-01-01T00:00:00Z' });
    await admin('POST', `/${f.id}/cancel`);
    expect(await manifest(tvA, f.id)).toHaveLength(0);
  });

  it('drops removed pieces from the manifest', async () => {
    const feed = baseFeed();
    const f = await withFeed([s.partnerA.id], () => feed);
    await sync(f.id);
    feed.blocks.pop();
    await sync(f.id);
    expect((await manifest(tvA, f.id)).map((i) => i.block)).toEqual(['b1', 'b1', 'b2']);
  });

  it('does not send to an inactive partner', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    await t.db.update(partners).set({ status: 'inactive' }).where(eq(partners.id, s.partnerA.id));
    const { listEligible } = await import('../src/campaigns/eligibility');
    expect((await listEligible(t.db, s.partnerA.id)).filter((i) => i.campaignId === f.id)).toEqual([]);
    await t.db.update(partners).set({ status: 'active' }).where(eq(partners.id, s.partnerA.id));
  });
});

describe('invisible to partners', () => {
  let f: { id: string };
  let cardId: string;
  let imageId: string;
  const today = new Date();
  const day = (d: number) => new Date(today.getTime() + d * 86_400_000).toISOString().slice(0, 10);
  const RANGE = `from=${day(-2)}&to=${day(1)}`;

  beforeAll(async () => {
    web = new Map();
    serveFiles();
    f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    const rows = await rowsOf(f.id);
    cardId = rows.find((r) => r.externalId === 'p1')!.id;
    imageId = rows.find((r) => r.externalId === 'p4')!.id;
    // plays on both partners' screens, including one the API would not have accepted for B
    for (const [partnerId, m] of [[s.partnerA.id, cardId], [s.partnerA.id, imageId], [s.partnerB.id, cardId]] as const) {
      await t.db.insert(plays).values({
        id: randomUUID(), campaignId: f.id, partnerId, mediaId: m, mediaType: m === cardId ? 'card' : 'image', playedAt: new Date(),
      });
    }
  });

  it('does not appear in the partner campaign list, detail or plans', async () => {
    for (const cookie of [s.gerenteA, s.gerenteB]) {
      const list = (await req('GET', '/api/campaigns', cookie)).json();
      expect(JSON.stringify(list)).not.toContain(f.id);
      expect((await req('GET', `/api/campaigns/${f.id}`, cookie)).statusCode).toBe(404);
      expect((await req('POST', `/api/campaigns/${f.id}/pause`, cookie)).statusCode).toBeGreaterThanOrEqual(400);
      expect((await req('POST', `/api/campaigns/${f.id}/pieces/${cardId}/approve`, cookie)).statusCode).toBeGreaterThanOrEqual(400);
    }
    expect((await req('GET', '/api/admin/network', s.gerenteA)).statusCode).toBe(403);
    // untouched by the attempts above
    expect((await admin('GET', '')).json().campaigns.find((c: Json) => c.id === f.id).status).toBe('active');
  });

  it('is left out of the partner dashboard', async () => {
    const before = (await req('GET', '/api/dashboard', s.gerenteA)).json();
    const own = await t.db.select().from(plays).where(eq(plays.partnerId, s.partnerA.id));
    expect(own.length).toBeGreaterThan(0); // network plays exist on A...
    expect(before.stats.live).toBe(0);
    expect(before.stats.playsToday).toBe(0); // ...and are not counted
    expect(before.stats.plays7d).toBe(0);
    expect(JSON.stringify(before)).not.toContain(f.id);
    expect((await req('GET', '/api/dashboard', s.gerenteB)).json().stats.plays7d).toBe(0);
  });

  it('is left out of partner reports (json and csv) but shown to the admin', async () => {
    for (const cookie of [s.gerenteA, s.gerenteB]) {
      expect((await req('GET', `/api/reports/plays?${RANGE}`, cookie)).json().campaigns).toEqual([]);
      const csv = (await req('GET', `/api/reports/plays.csv?${RANGE}`, cookie)).body.replace(/^\uFEFF/, '').trim().split('\r\n');
      expect(csv).toHaveLength(1);
    }
    const adminReport = (await req('GET', `/api/reports/plays?${RANGE}`, s.admin)).json().campaigns as Json[];
    const net = adminReport.find((c) => c.campaignId === f.id)!;
    expect(net).toMatchObject({ kind: 'network', total: 3 });
    expect(net.pieces.map((p: Json) => [p.mediaType, p.total]).sort()).toEqual([['card', 2], ['image', 1]]);
    expect((await req('GET', `/api/reports/plays.csv?${RANGE}`, s.admin)).body).toContain('rede');
  });

  it('keeps the media private to the partner manager and open to the eligible TV', async () => {
    for (const cookie of [s.gerenteA, s.gerenteB]) {
      expect((await req('GET', `/api/media/${imageId}`, cookie)).statusCode).toBe(404);
      expect((await req('GET', `/api/media/${cardId}`, cookie)).statusCode).toBe(404);
    }
    const img = await req('GET', `/api/media/${imageId}`, tvA);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.rawPayload.equals(Buffer.concat([PNG_BYTES, Buffer.from([9])]))).toBe(true);
    expect((await req('GET', `/api/media/${cardId}`, tvA)).statusCode).toBe(200); // card picture
    expect((await req('GET', `/api/media/${imageId}`, tvB)).statusCode).toBe(404); // TV not chosen
    expect((await req('GET', `/api/media/${imageId}`, s.admin)).statusCode).toBe(200);
  });

  it('a card without picture has no file to serve', async () => {
    const p2 = (await rowsOf(f.id)).find((r) => r.externalId === 'p2')!;
    expect((await req('GET', `/api/media/${p2.id}`, tvA)).statusCode).toBe(404);
    expect((await req('GET', `/api/media/${p2.id}`, s.admin)).statusCode).toBe(404);
  });

  it('stops serving media once the campaign is paused', async () => {
    const g = await withFeed([s.partnerA.id]);
    await sync(g.id);
    const id = (await rowsOf(g.id))[0]!.id;
    expect((await req('GET', `/api/media/${id}`, tvA)).statusCode).toBe(200);
    await admin('POST', `/${g.id}/pause`);
    expect((await req('GET', `/api/media/${id}`, tvA)).statusCode).toBe(404);
  });
});

describe('plays', () => {
  const play = (campaignId: string, mediaId: string) => ({ id: randomUUID(), campaignId, mediaId, playedAt: new Date().toISOString() });

  it('records a card play from a chosen partner and rejects an unchosen one', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    const rows = await rowsOf(f.id);
    const card = rows.find((r) => r.externalId === 'p1')!;
    const video = rows.find((r) => r.externalId === 'p3')!;

    const a = play(f.id, card.id);
    const ok = await req('POST', '/api/player/plays', tvA, { plays: [a, play(f.id, video.id)] });
    expect(ok.json().accepted).toHaveLength(2);
    expect(ok.json().rejected).toEqual([]);
    const [row] = await t.db.select().from(plays).where(eq(plays.id, a.id));
    expect(row).toMatchObject({ partnerId: s.partnerA.id, campaignId: f.id, mediaId: card.id, mediaType: 'card' });

    const b = play(f.id, card.id);
    const no = await req('POST', '/api/player/plays', tvB, { plays: [b] });
    expect(no.json()).toEqual({ accepted: [], rejected: [b.id] });
    expect(await t.db.select().from(plays).where(eq(plays.id, b.id))).toEqual([]);

    // once B is chosen it counts there too
    await admin('PATCH', `/${f.id}`, { partnerIds: [s.partnerA.id, s.partnerB.id] });
    const c = play(f.id, card.id);
    expect((await req('POST', '/api/player/plays', tvB, { plays: [c] })).json().accepted).toEqual([c.id]);
  });

  it('rejects a mismatched campaign/media pair', async () => {
    const f = await withFeed([s.partnerA.id]);
    await sync(f.id);
    const g = await withFeed([s.partnerA.id]);
    await sync(g.id);
    const m = (await rowsOf(g.id))[0]!;
    const p = play(f.id, m.id);
    expect((await req('POST', '/api/player/plays', tvA, { plays: [p] })).json().rejected).toEqual([p.id]);
  });
});
