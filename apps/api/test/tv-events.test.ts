import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, multipart, seed } from './helpers/app';
import { pj } from './helpers/fixtures';
import { PNG_BYTES } from './helpers/mp4';

let t: Awaited<ReturnType<typeof createTestApp>>;
let s: Awaited<ReturnType<typeof seed>>;
let tvA: string;
beforeAll(async () => {
  t = await createTestApp();
  s = await seed(t.app, t.db);
  const { code } = (await t.app.inject({ method: 'POST', url: '/api/partner/player-code', headers: { cookie: s.gerenteA } })).json();
  const login = await t.app.inject({ method: 'POST', url: '/api/player/code-login', payload: { code } });
  tvA = `kraken_tv=${login.cookies.find((c) => c.name === 'kraken_tv')!.value}`;
});
afterAll(() => t.close());

const events = [
  { kind: 'load_timeout', mediaId: '0190a000-0000-7000-8000-000000000001', detail: 'readyState=1 networkState=2', at: '2026-10-13T12:00:00Z' },
  { kind: 'play_rejected', detail: 'NotAllowedError', at: '2026-10-13T12:00:05Z' },
];

describe('TV diagnostics', () => {
  it('the TV reports problems and its partner sees them, newest first, with the TV browser', async () => {
    const res = await t.app.inject({
      method: 'POST', url: '/api/player/events', headers: { cookie: tvA, 'user-agent': 'Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/120' },
      payload: { events },
    });
    expect(res.statusCode).toBe(204);
    const list = (await t.app.inject({ method: 'GET', url: '/api/partner/tv-events', headers: { cookie: s.gerenteA } })).json();
    expect(list.events.map((e: { kind: string }) => e.kind)).toEqual(['play_rejected', 'load_timeout']);
    expect(list.events[0]).toMatchObject({ detail: 'NotAllowedError', userAgent: expect.stringContaining('Silk') });
    expect(list.events[1].media).toBeNull(); // media no longer on the server
    expect((await t.app.inject({ method: 'GET', url: '/api/partner/tv-events', headers: { cookie: s.gerenteB } })).json().events).toEqual([]);
  });

  it('names the media and subscription each problem was about; Kraken content only by its kind', async () => {
    const inject = (method: 'GET' | 'POST', url: string, payload?: object) =>
      t.app.inject({ method, url, headers: { cookie: s.gerenteA }, payload });
    const planId = (await inject('POST', '/api/partner/plans', { name: 'Ouro', frequencyLevel: 'high', maxImages: 1 })).json().plan.id;
    const advertiserId = (await inject('POST', '/api/partner/advertisers', { name: 'Loja', ...pj() })).json().advertiser.id;
    const c = (await inject('POST', '/api/campaigns', {
      advertiserId, planId, name: 'Loja · Ouro', startsAt: '2026-01-01T00:00:00Z', endsAt: '2030-01-01T00:00:00Z',
    })).json().campaign;
    const m = multipart({ filename: 'banner.png', contentType: 'image/png', data: PNG_BYTES });
    const piece = (await t.app.inject({
      method: 'POST', url: `/api/campaigns/${c.id}/pieces`, headers: { cookie: s.gerenteA, ...m.headers }, payload: m.payload,
    })).json().piece;
    await t.app.inject({
      method: 'POST', url: '/api/player/events', headers: { cookie: tvA },
      payload: { events: [{ kind: 'image_error', mediaId: piece.id, at: '2026-10-13T13:00:00Z' }] },
    });
    const [event] = (await inject('GET', '/api/partner/tv-events')).json().events;
    expect(event.media).toEqual({ name: 'Imagem 01', type: 'image', kind: 'commercial', campaignId: c.id, campaignName: 'Loja · Ouro' });
  });

  it('keeps the version of the player that sent each problem, next to the one now deployed', async () => {
    const send = (payload: object) => t.app.inject({ method: 'POST', url: '/api/player/events', headers: { cookie: tvA }, payload });
    await send({ version: 'abc123', events: [{ kind: 'stalled', detail: 'novo', at: '2026-11-27T19:00:00Z' }] });
    await send({ events: [{ kind: 'stalled', detail: 'player antigo, sem versão', at: '2026-11-27T19:00:01Z' }] });
    const list = (await t.app.inject({ method: 'GET', url: '/api/partner/tv-events', headers: { cookie: s.gerenteA } })).json();
    expect(list.version).toBe('t');
    expect(list.events.slice(0, 2).map((e: { playerVersion: string | null }) => e.playerVersion)).toEqual([null, 'abc123']);
  });

  it('validates input and requires a TV session', async () => {
    expect((await t.app.inject({ method: 'POST', url: '/api/player/events', payload: { events } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/player/events', headers: { cookie: tvA }, payload: { events: [{ kind: 'x'.repeat(200), at: 'ontem' }] } })).statusCode).toBe(400);
  });

  it('keeps only the latest 100 events per partner', async () => {
    for (let i = 0; i < 3; i++) {
      await t.app.inject({
        method: 'POST', url: '/api/player/events', headers: { cookie: tvA },
        payload: { events: Array.from({ length: 50 }, (_, j) => ({ kind: 'stalled', detail: `${i}-${j}`, at: '2026-10-13T12:00:00Z' })) },
      });
    }
    const list = (await t.app.inject({ method: 'GET', url: '/api/partner/tv-events', headers: { cookie: s.gerenteA } })).json();
    expect(list.events).toHaveLength(100);
    expect(list.events[0].detail).toBe('2-49');
  });
});

describe('connected TVs', () => {
  const get = (url: string, cookie: string) => t.app.inject({ method: 'GET', url, headers: { cookie } });
  const tvLogin = async (ua: string) => {
    const { code } = (await t.app.inject({ method: 'POST', url: '/api/partner/player-code', headers: { cookie: s.gerenteA } })).json();
    const login = await t.app.inject({ method: 'POST', url: '/api/player/code-login', payload: { code } });
    const cookie = `kraken_tv=${login.cookies.find((c) => c.name === 'kraken_tv')!.value}`;
    await t.app.inject({ method: 'GET', url: '/api/player/manifest', headers: { cookie, 'user-agent': ua } });
    return cookie;
  };

  it('lists each TV browser with its device, when it was last seen, and whether it is online', async () => {
    await tvLogin('Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/120');
    const { tvs } = (await get('/api/partner/tvs', s.gerenteA)).json();
    const silk = tvs.find((x: { userAgent: string | null }) => x.userAgent?.includes('Silk'));
    expect(silk).toMatchObject({ online: true, label: null });
    expect(silk.lastSeenAt).toBeTruthy();
    expect((await get('/api/partner/tvs', s.gerenteB)).json().tvs).toEqual([]);
  });

  it('names a TV, ties its problems to it, and disconnects only that TV', async () => {
    const cookie = await tvLogin('Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) Samsung');
    const other = await tvLogin('Mozilla/5.0 (Web0S; Linux) LG');
    const tv = (await get('/api/partner/tvs', s.gerenteA)).json().tvs.find((x: { userAgent: string }) => x.userAgent.includes('Tizen'));
    expect((await t.app.inject({ method: 'PATCH', url: `/api/partner/tvs/${tv.id}`, headers: { cookie: s.gerenteB }, payload: { label: 'x' } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/partner/tvs/${tv.id}`, headers: { cookie: s.gerenteA }, payload: { label: ' Recepção ' } })).statusCode).toBe(204);
    await t.app.inject({ method: 'POST', url: '/api/player/events', headers: { cookie }, payload: { events: [{ kind: 'stalled', at: '2026-10-13T12:00:00Z' }] } });
    const [event] = (await get('/api/partner/tv-events', s.gerenteA)).json().events;
    expect(event).toMatchObject({ kind: 'stalled', tvId: tv.id, tvLabel: 'Recepção' });

    expect((await t.app.inject({ method: 'DELETE', url: `/api/partner/tvs/${tv.id}`, headers: { cookie: s.gerenteB } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/partner/tvs/${tv.id}`, headers: { cookie: s.gerenteA } })).statusCode).toBe(204);
    expect((await get('/api/player/manifest', cookie)).statusCode).toBe(401);
    expect((await get('/api/player/manifest', other)).statusCode).toBe(200);
    // The problem stays in the history after its TV is gone.
    expect((await get('/api/partner/tv-events', s.gerenteA)).json().events[0]).toMatchObject({ kind: 'stalled', tvId: null });
  });
});
