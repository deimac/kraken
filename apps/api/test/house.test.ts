import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listEligible } from '../src/campaigns/eligibility';
import { createTestApp, multipart, seed } from './helpers/app';
import { PNG_BYTES, buildMp4 } from './helpers/mp4';

let t: Awaited<ReturnType<typeof createTestApp>>;
let s: Awaited<ReturnType<typeof seed>>;

const req = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie?: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload: payload as object });
const upload = (cookie: string, file: { filename: string; contentType: string; data: Buffer }, query = '') => {
  const m = multipart(file);
  return t.app.inject({ method: 'POST', url: `/api/partner/house/media${query}`, headers: { cookie, ...m.headers }, payload: m.payload });
};
const png = { filename: 'logo.png', contentType: 'image/png', data: PNG_BYTES };
const mp4 = { filename: 'promo.mp4', contentType: 'video/mp4', data: buildMp4({ durationMs: 400_000 }) };
const houseItems = async () => (await listEligible(t.db, s.partnerA.id)).filter((i) => i.kind === 'house');

beforeAll(async () => {
  t = await createTestApp({ maxImageBytes: 1024 * 1024, maxVideoBytes: 1024 * 1024 });
  s = await seed(t.app, t.db);
});
afterAll(() => t.close());

describe('partner media (Minhas Mídias)', () => {
  it('starts empty with defaults and only partners can use it', async () => {
    expect((await req('GET', '/api/partner/house', s.gerenteA)).json()).toEqual({
      house: { active: true, frequencyLevel: 'medium', mediaOrder: 'random' }, media: [], totalPlays: 0,
    });
    expect((await req('GET', '/api/partner/house', s.admin)).statusCode).toBe(403);
  });

  it('uploads as many media as wanted, with no plan limits, straight to the TV queue', async () => {
    for (let i = 0; i < 3; i++) expect((await upload(s.gerenteA, png, '?displaySeconds=8')).statusCode).toBe(201);
    // No plan: no video length limit either (this one is 400 s).
    const video = await upload(s.gerenteA, mp4);
    expect(video.json().piece).toMatchObject({ status: 'approved', originalName: 'Vídeo 01' });
    const { media } = (await req('GET', '/api/partner/house', s.gerenteA)).json();
    expect(media.map((m: { originalName: string }) => m.originalName)).toEqual(['Imagem 01', 'Imagem 02', 'Imagem 03', 'Vídeo 01']);
    expect(media[0].displaySeconds).toBe(8);
    const items = await houseItems();
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ kind: 'house', frequencyLevel: 'medium', order: 'random' });
    // Partner B sees nothing of it.
    expect((await req('GET', '/api/partner/house', s.gerenteB)).json().media).toEqual([]);
    expect((await listEligible(t.db, s.partnerB.id)).some((i) => i.kind === 'house')).toBe(false);
  });

  it('keeps house media out of the subscriptions list', async () => {
    expect((await req('GET', '/api/campaigns', s.gerenteA)).json().campaigns).toEqual([]);
  });

  it('settings: frequency, order, and the switch for all of them', async () => {
    const res = await req('PATCH', '/api/partner/house', s.gerenteA, { frequencyLevel: 'high', mediaOrder: 'sequence' });
    expect(res.json().house).toEqual({ active: true, frequencyLevel: 'high', mediaOrder: 'sequence' });
    expect((await houseItems())[0]).toMatchObject({ frequencyLevel: 'high', order: 'sequence' });
    await req('PATCH', '/api/partner/house', s.gerenteA, { active: false });
    expect(await houseItems()).toEqual([]);
    await req('PATCH', '/api/partner/house', s.gerenteA, { active: true });
    expect(await houseItems()).toHaveLength(4);
    expect((await req('PATCH', '/api/partner/house', s.gerenteA, { mediaOrder: 'alfabetica' })).statusCode).toBe(400);
  });

  it('pauses, resumes and removes one media', async () => {
    const [first] = (await req('GET', '/api/partner/house', s.gerenteA)).json().media;
    expect((await req('POST', `/api/partner/house/media/${first.id}/pause`, s.gerenteA)).json().piece.status).toBe('paused');
    expect(await houseItems()).toHaveLength(3);
    expect((await req('POST', `/api/partner/house/media/${first.id}/pause`, s.gerenteA)).statusCode).toBe(404);
    expect((await req('POST', `/api/partner/house/media/${first.id}/resume`, s.gerenteA)).json().piece.status).toBe('approved');
    expect((await req('POST', `/api/partner/house/media/${first.id}/remove`, s.gerenteB)).statusCode).toBe(404);
    expect((await req('POST', `/api/partner/house/media/${first.id}/remove`, s.gerenteA)).json().piece.status).toBe('removed');
    expect((await req('GET', '/api/partner/house', s.gerenteA)).json().media).toHaveLength(3);
  });

  it('moves a media up or down; the TV plays them in that order', async () => {
    const names = (list: { originalName: string }[]) => list.map((m) => m.originalName);
    const before = (await req('GET', '/api/partner/house', s.gerenteA)).json().media;
    expect(names(before)).toEqual(['Imagem 02', 'Imagem 03', 'Vídeo 01']);
    const moved = (await req('POST', `/api/partner/house/media/${before[2].id}/move`, s.gerenteA, { direction: 'up' })).json().media;
    expect(names(moved)).toEqual(['Imagem 02', 'Vídeo 01', 'Imagem 03']);
    // Moving the first one up changes nothing.
    const same = (await req('POST', `/api/partner/house/media/${before[0].id}/move`, s.gerenteA, { direction: 'up' })).json().media;
    expect(names(same)).toEqual(['Imagem 02', 'Vídeo 01', 'Imagem 03']);
    expect((await houseItems()).map((i) => i.media.id)).toEqual(moved.map((m: { id: string }) => m.id));
  });
});
