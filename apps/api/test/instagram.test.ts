import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstagramConfig } from '../src/config';
import { instagramConnections, krakenPlans, partners } from '../src/db/schema';
import { openToken } from '../src/instagram/crypto';
import { createTestApp, seed } from './helpers/app';
import { createPartner, createUser, login } from './helpers/fixtures';
import { fakeFetch } from './helpers/meta';

const cfg: InstagramConfig = {
  appId: '123', appSecret: 'shh', tokenKey: Buffer.alloc(32, 9), publicUrl: 'https://ads.example.com',
  redirectUri: 'https://ads.example.com/api/partner/instagram/callback',
};

// What Meta answers in each test; tests change it before calling the callback.
let meta: { permissions: string; profile: { user_id: string; username: string; account_type: string }; shortStatus: number };
const reset = () => {
  meta = {
    permissions: 'instagram_business_basic,instagram_business_content_publish',
    profile: { user_id: '999', username: 'ironberg', account_type: 'BUSINESS' },
    shortStatus: 200,
  };
};
const f = fakeFetch({
  'POST api.instagram.com/oauth/access_token': () => ({
    status: meta.shortStatus,
    body: meta.shortStatus === 200 ? { data: [{ access_token: 'short-tok', user_id: 111, permissions: meta.permissions }] } : { error: { code: 1 } },
  }),
  'GET graph.instagram.com/access_token': () => ({ body: { access_token: 'IGAA-long-token', token_type: 'bearer', expires_in: 5184000 } }),
  'GET graph.instagram.com/v26.0/me': () => ({ body: meta.profile }),
});

let t: Awaited<ReturnType<typeof createTestApp>>;
let s: Awaited<ReturnType<typeof seed>>;
let planId: string;
beforeAll(async () => {
  t = await createTestApp({ instagram: cfg, fetch: f });
  s = await seed(t.app, t.db);
  const [plan] = await t.db.insert(krakenPlans).values({ name: 'Stories', instagramStories: true }).returning();
  planId = plan!.id;
  await t.db.update(partners).set({ krakenPlanId: planId }).where(eq(partners.id, s.partnerA.id));
});
afterAll(() => t.close());
beforeEach(async () => {
  reset();
  f.calls.length = 0;
  await t.db.delete(instagramConnections);
  await t.db.update(partners).set({ krakenPlanId: planId }).where(eq(partners.id, s.partnerA.id));
});

const get = (url: string, cookie?: string) => t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

/** Starts the login as partner A: returns the state Meta would send back and the cookie header for the callback. */
async function connect(session = s.gerenteA) {
  const res = await get('/api/partner/instagram/connect', session);
  expect(res.statusCode).toBe(302);
  const state = new URL(res.headers.location as string).searchParams.get('state')!;
  const c = res.cookies.find((x) => x.name === 'kraken_ig_state')!;
  return { state, cookie: `${session}; kraken_ig_state=${c.value}`, res };
}

const callback = (query: string, cookie: string) => get(`/api/partner/instagram/callback?${query}`, cookie);
const motivo = (res: { headers: Record<string, unknown> }) =>
  new URL(res.headers.location as string, 'https://x').searchParams.get('motivo');
const rows = () => t.db.select().from(instagramConnections);

describe('Instagram connection (partner)', () => {
  it('reports availability by plan', async () => {
    expect((await get('/api/partner/instagram', s.gerenteB)).json()).toEqual({ available: false, reason: 'plano', connection: null });
    expect((await get('/api/partner/instagram', s.gerenteA)).json()).toEqual({ available: true, connection: null });
  });

  it('reports not configured when the integration is off', async () => {
    const off = await createTestApp({ instagram: null });
    const so = await seed(off.app, off.db);
    expect((await off.app.inject({ method: 'GET', url: '/api/partner/instagram', headers: { cookie: so.gerenteA } })).json())
      .toEqual({ available: false, reason: 'nao_configurado', connection: null });
    await off.close();
  }, 30_000); // builds a second app: database, migrations and seed

  it('connect redirects to Instagram with a state cookie', async () => {
    const { state, res } = await connect();
    expect(res.headers.location).toMatch(/^https:\/\/www\.instagram\.com\/oauth\/authorize\?/);
    const c = res.cookies.find((x) => x.name === 'kraken_ig_state')!;
    expect(c.httpOnly).toBe(true);
    expect(c.path).toBe('/api/partner/instagram');
    expect(c.value.startsWith(`${state}.`)).toBe(true);
    expect(state.length).toBeGreaterThanOrEqual(40);
  });

  it('connect refuses partners whose plan lacks the feature', async () => {
    const res = await get('/api/partner/instagram/connect', s.gerenteB);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'plano_sem_instagram' });
  });

  it('callback stores an encrypted connection', async () => {
    const { state, cookie } = await connect();
    const res = await callback(`code=abc%23_&state=${state}`, cookie);
    expect(res.headers.location).toBe('/parceiro/configuracoes?instagram=ok');
    expect(new URLSearchParams(f.calls[0]!.body).get('code')).toBe('abc');
    const [row] = await rows();
    expect(row).toMatchObject({ partnerId: s.partnerA.id, igUserId: '999', igAppUserId: '111', username: 'ironberg', status: 'connected' });
    expect(openToken(cfg.tokenKey, row!.tokenCiphertext)).toBe('IGAA-long-token');
    expect(row!.tokenCiphertext).not.toContain('IGAA-long-token');
    expect(row!.tokenExpiresAt.getTime() - row!.tokenRefreshedAt.getTime()).toBe(5184000 * 1000);
    expect(row!.nextCheckAt.getTime() - row!.connectedAt.getTime()).toBe(12 * 3600 * 1000);
    expect(res.cookies.find((x) => x.name === 'kraken_ig_state')?.value).toBe('');
  });

  it('status never exposes the token', async () => {
    const { state, cookie } = await connect();
    await callback(`code=abc&state=${state}`, cookie);
    const res = await get('/api/partner/instagram', s.gerenteA);
    expect(res.json().connection).toMatchObject({ username: 'ironberg', accountType: 'BUSINESS', status: 'connected', lastError: null });
    expect(res.body).not.toContain('IGAA-long-token');
    expect(res.body).not.toContain('tokenCiphertext');
    expect(res.body).not.toContain('v1:');
  });

  it('callback with a wrong or missing state stores nothing', async () => {
    const { cookie } = await connect();
    expect(motivo(await callback('code=abc&state=forged', cookie))).toBe('estado_invalido');
    expect(motivo(await callback('code=abc', cookie))).toBe('estado_invalido');
    expect(f.calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('replaying the callback is refused', async () => {
    const { state, cookie } = await connect();
    await callback(`code=abc&state=${state}`, cookie);
    await t.db.delete(instagramConnections);
    // The browser no longer has the state cookie after the first callback.
    expect(motivo(await callback(`code=abc&state=${state}`, s.gerenteA))).toBe('estado_invalido');
    expect(await rows()).toHaveLength(0);
  });

  it('the state belongs to the user who started the login', async () => {
    const started = await connect();
    // Another partner user signs in on the same browser before the callback.
    const res = await callback(`code=abc&state=${started.state}`, started.cookie.replace(s.gerenteA, s.gerenteB));
    expect(motivo(res)).toBe('estado_invalido');
    expect(f.calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('other OAuth errors are failures, not cancellations', async () => {
    const { state, cookie } = await connect();
    expect(motivo(await callback(`error=server_error&state=${state}`, cookie))).toBe('falha_meta');
  });

  it('user cancel', async () => {
    const { state, cookie } = await connect();
    const res = await callback(`error=access_denied&error_reason=user_denied&state=${state}`, cookie);
    expect(res.headers.location).toBe('/parceiro/configuracoes?instagram=cancelado');
    expect(f.calls).toHaveLength(0);
  });

  it('missing publish permission', async () => {
    meta.permissions = 'instagram_business_basic';
    const { state, cookie } = await connect();
    expect(motivo(await callback(`code=abc&state=${state}`, cookie))).toBe('permissao_publicacao');
    expect(await rows()).toHaveLength(0);
  });

  it('personal account is refused', async () => {
    meta.profile.account_type = 'PERSONAL';
    const { state, cookie } = await connect();
    expect(motivo(await callback(`code=abc&state=${state}`, cookie))).toBe('conta_nao_profissional');
    expect(await rows()).toHaveLength(0);
  });

  it('same Instagram account on another partner is refused', async () => {
    const other = await createPartner(t.db, `outro-${Date.now()}`);
    await t.db.update(partners).set({ krakenPlanId: planId }).where(eq(partners.id, other.id));
    const email = `o${Date.now()}@o.com`;
    await createUser(t.db, { email, password: 'senha-forte-1', role: 'partner_user', partnerId: other.id });
    const so = await login(t.app, email, 'senha-forte-1');
    const first = await connect(so);
    expect((await callback(`code=abc&state=${first.state}`, first.cookie)).headers.location).toBe('/parceiro/configuracoes?instagram=ok');
    const { state, cookie } = await connect();
    expect(motivo(await callback(`code=abc&state=${state}`, cookie))).toBe('ja_conectada');
    const all = await rows();
    expect(all.map((r) => r.partnerId)).toEqual([other.id]);
  });

  it('reconnecting with another account replaces it', async () => {
    let c = await connect();
    await callback(`code=abc&state=${c.state}`, c.cookie);
    meta.profile = { user_id: '1000', username: 'ironberg2', account_type: 'MEDIA_CREATOR' };
    c = await connect();
    expect((await callback(`code=abc&state=${c.state}`, c.cookie)).headers.location).toBe('/parceiro/configuracoes?instagram=ok');
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ partnerId: s.partnerA.id, igUserId: '1000', username: 'ironberg2' });
  });

  it('plan removed during login', async () => {
    const { state, cookie } = await connect();
    await t.db.update(partners).set({ krakenPlanId: null }).where(eq(partners.id, s.partnerA.id));
    expect(motivo(await callback(`code=abc&state=${state}`, cookie))).toBe('plano_sem_instagram');
    expect(f.calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('meta failure', async () => {
    meta.shortStatus = 500;
    const { state, cookie } = await connect();
    expect(motivo(await callback(`code=abc&state=${state}`, cookie))).toBe('falha_meta');
    expect(await rows()).toHaveLength(0);
  });

  it('disconnect deletes only the session partner', async () => {
    const { state, cookie } = await connect();
    await callback(`code=abc&state=${state}`, cookie);
    const post = (cookie: string) => t.app.inject({ method: 'POST', url: '/api/partner/instagram/disconnect', headers: { cookie } });
    expect((await post(s.gerenteB)).json()).toEqual({ ok: true });
    expect(await rows()).toHaveLength(1);
    expect((await post(s.gerenteA)).json()).toEqual({ ok: true });
    expect(await rows()).toHaveLength(0);
    expect((await get('/api/partner/instagram', s.gerenteA)).json().connection).toBeNull();
  });

  it('partner B never sees partner A connection', async () => {
    const { state, cookie } = await connect();
    await callback(`code=abc&state=${state}`, cookie);
    expect((await get('/api/partner/instagram', s.gerenteB)).json().connection).toBeNull();
  });

  it('other roles are refused', async () => {
    expect((await get('/api/partner/instagram', s.admin)).statusCode).toBe(403);
    expect((await get('/api/partner/instagram')).statusCode).toBe(401);
    expect((await get('/api/partner/instagram/callback?code=a&state=b')).statusCode).toBe(401);
  });
});
