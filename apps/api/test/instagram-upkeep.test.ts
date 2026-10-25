import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstagramConfig } from '../src/config';
import type { Db } from '../src/db/client';
import { instagramConnections } from '../src/db/schema';
import { openToken, sealToken } from '../src/instagram/crypto';
import { runInstagramUpkeep } from '../src/instagram/upkeep';
import { createTestDb } from './helpers/db';
import { createPartner } from './helpers/fixtures';
import { fakeFetch } from './helpers/meta';

const cfg: InstagramConfig = {
  appId: '123', appSecret: 'shh', tokenKey: Buffer.alloc(32, 5), publicUrl: 'https://ads.example.com',
  redirectUri: 'https://ads.example.com/api/partner/instagram/callback',
};
const H = 3600 * 1000;
const D = 24 * H;
const now = new Date('2026-10-25T12:00:00Z');
const at = (ms: number) => new Date(now.getTime() + ms);

let refresh: { status: number; body: unknown };
const f = fakeFetch({ 'GET graph.instagram.com/refresh_access_token': () => refresh });

let db: Db;
let close: () => Promise<void>;
let partnerId: string;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  partnerId = (await createPartner(db, 'ig-upkeep')).id;
});
afterAll(() => close());
beforeEach(async () => {
  refresh = { status: 200, body: { access_token: 'IGAA-new', token_type: 'bearer', expires_in: 5184000 } };
  f.calls.length = 0;
  await db.delete(instagramConnections);
});

async function connection(o: { expiresIn: number; age: number; nextCheck?: number; status?: 'connected' | 'needs_reconnect' }) {
  await db.insert(instagramConnections).values({
    partnerId, igUserId: '999', igAppUserId: '111', username: 'ironberg', accountType: 'BUSINESS',
    tokenCiphertext: sealToken(cfg.tokenKey, 'IGAA-old'),
    tokenExpiresAt: at(o.expiresIn), tokenRefreshedAt: at(-o.age), nextCheckAt: at(o.nextCheck ?? -1000),
    status: o.status ?? 'connected', connectedAt: at(-o.age),
  });
}
const row = async () => (await db.select().from(instagramConnections).where(eq(instagramConnections.partnerId, partnerId)))[0]!;
const run = () => runInstagramUpkeep(db, cfg, f, now);

describe('Instagram token upkeep', () => {
  it('does nothing before next_check_at', async () => {
    await connection({ expiresIn: 10 * D, age: 50 * D, nextCheck: H });
    expect(await run()).toEqual({ refreshed: 0, reconnect: 0, retry: 0, skipped: 0 });
    expect(f.calls).toHaveLength(0);
  });

  it('outside the 14-day window only reschedules', async () => {
    await connection({ expiresIn: 30 * D, age: 30 * D });
    expect(await run()).toMatchObject({ skipped: 1 });
    expect(f.calls).toHaveLength(0);
    expect((await row()).nextCheckAt).toEqual(at(12 * H));
  });

  it('a token younger than 24h is not refreshed', async () => {
    await connection({ expiresIn: 10 * D, age: 2 * H });
    expect(await run()).toMatchObject({ skipped: 1 });
    expect(f.calls).toHaveLength(0);
  });

  it('refreshes inside the window', async () => {
    await connection({ expiresIn: 10 * D, age: 50 * D });
    expect(await run()).toMatchObject({ refreshed: 1 });
    const r = await row();
    expect(openToken(cfg.tokenKey, r.tokenCiphertext)).toBe('IGAA-new');
    expect(r.tokenExpiresAt).toEqual(at(5184000 * 1000));
    expect(r.tokenRefreshedAt).toEqual(now);
    expect(r.nextCheckAt).toEqual(at(12 * H));
    expect(r).toMatchObject({ status: 'connected', lastError: null });
    expect(new URL(f.calls[0]!.url).searchParams.get('access_token')).toBe('IGAA-old');
  });

  it('expired token asks for reconnect without calling Meta', async () => {
    await connection({ expiresIn: -H, age: 61 * D });
    expect(await run()).toMatchObject({ reconnect: 1 });
    expect(f.calls).toHaveLength(0);
    expect(await row()).toMatchObject({ status: 'needs_reconnect', lastError: 'A conexão expirou. Reconecte o Instagram.' });
  });

  it('terminal error asks for reconnect', async () => {
    refresh = { status: 400, body: { error: { code: 190, type: 'OAuthException' } } };
    await connection({ expiresIn: 5 * D, age: 55 * D });
    expect(await run()).toMatchObject({ reconnect: 1 });
    expect(await row()).toMatchObject({ status: 'needs_reconnect', lastError: 'O Instagram recusou a conexão. Reconecte a conta.' });
  });

  it('transient error retries in an hour and keeps the token', async () => {
    refresh = { status: 500, body: {} };
    await connection({ expiresIn: 5 * D, age: 55 * D });
    const before = (await row()).tokenCiphertext;
    expect(await run()).toMatchObject({ retry: 1 });
    const r = await row();
    expect(r).toMatchObject({ status: 'connected', lastError: null, tokenCiphertext: before });
    expect(r.nextCheckAt).toEqual(at(H));
  });

  it('needs_reconnect rows are left alone', async () => {
    await connection({ expiresIn: 5 * D, age: 55 * D, status: 'needs_reconnect' });
    expect(await run()).toEqual({ refreshed: 0, reconnect: 0, retry: 0, skipped: 0 });
    expect(f.calls).toHaveLength(0);
  });

  it('two concurrent runs refresh once', async () => {
    await connection({ expiresIn: 10 * D, age: 50 * D });
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.refreshed + b.refreshed).toBe(1);
    expect(f.calls).toHaveLength(1);
  });

  it('a reconnect during the renewal wins over the renewed old token', async () => {
    await connection({ expiresIn: 10 * D, age: 50 * D });
    // The partner reconnects (another account) while Meta is answering the renewal.
    const racing: typeof fetch = async () => {
      await db.update(instagramConnections).set({
        igUserId: '1000', username: 'outra', tokenCiphertext: sealToken(cfg.tokenKey, 'IGAA-reconnected'),
        tokenExpiresAt: at(60 * D), tokenRefreshedAt: now, status: 'connected', lastError: null,
      }).where(eq(instagramConnections.partnerId, partnerId));
      return new Response(JSON.stringify({ access_token: 'IGAA-renewed-old', token_type: 'bearer', expires_in: 5184000 }), { status: 200 });
    };
    await runInstagramUpkeep(db, cfg, racing, now);
    const r = await row();
    expect(openToken(cfg.tokenKey, r.tokenCiphertext)).toBe('IGAA-reconnected');
    expect(r).toMatchObject({ igUserId: '1000', status: 'connected' });
  });

  it('a reconnect during a refused renewal is not flagged', async () => {
    await connection({ expiresIn: 10 * D, age: 50 * D });
    const racing: typeof fetch = async () => {
      await db.update(instagramConnections).set({ tokenCiphertext: sealToken(cfg.tokenKey, 'IGAA-reconnected') })
        .where(eq(instagramConnections.partnerId, partnerId));
      return new Response(JSON.stringify({ error: { code: 190 } }), { status: 400 });
    };
    await runInstagramUpkeep(db, cfg, racing, now);
    expect(await row()).toMatchObject({ status: 'connected', lastError: null });
  });
});
