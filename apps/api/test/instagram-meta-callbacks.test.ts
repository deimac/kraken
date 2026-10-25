import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstagramConfig } from '../src/config';
import { instagramConnections } from '../src/db/schema';
import { deletionCode, parseSignedRequest } from '../src/instagram/signed-request';
import { createTestApp, seed } from './helpers/app';

const cfg: InstagramConfig = {
  appId: '123', appSecret: 'shh', tokenKey: Buffer.alloc(32, 9), publicUrl: 'https://ads.example.com',
  redirectUri: 'https://ads.example.com/api/partner/instagram/callback',
};

/** Builds a signed_request the way Meta does: base64url(HMAC-SHA256(payload)) + "." + base64url(payload). */
function sign(payload: object, secret = cfg.appSecret): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${createHmac('sha256', secret).update(body).digest('base64url')}.${body}`;
}

let t: Awaited<ReturnType<typeof createTestApp>>;
let s: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => {
  t = await createTestApp({ instagram: cfg });
  s = await seed(t.app, t.db);
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.db.delete(instagramConnections);
  const now = new Date();
  await t.db.insert(instagramConnections).values({
    partnerId: s.partnerA.id, igUserId: '999', igAppUserId: '111', username: 'ironberg', accountType: 'BUSINESS',
    tokenCiphertext: 'v1:x', tokenExpiresAt: now, tokenRefreshedAt: now, nextCheckAt: now, connectedAt: now,
  });
});

const post = (url: string, form: Record<string, string>) =>
  t.app.inject({
    method: 'POST', url, payload: new URLSearchParams(form).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
const count = async () => (await t.db.select().from(instagramConnections)).length;

describe('Meta callbacks', () => {
  it('parseSignedRequest accepts a valid one and rejects a forged one', () => {
    expect(parseSignedRequest(sign({ algorithm: 'HMAC-SHA256', user_id: '999' }), 'shh')).toEqual({ userId: '999' });
    expect(parseSignedRequest(sign({ algorithm: 'HMAC-SHA256', user_id: '999' }, 'other'), 'shh')).toBeNull();
    expect(parseSignedRequest(sign({ algorithm: 'NONE', user_id: '999' }), 'shh')).toBeNull();
    expect(parseSignedRequest('garbage', 'shh')).toBeNull();
  });

  it('deletionCode is 16 hex characters and stable for the same day', () => {
    expect(deletionCode('shh', '999', '2026-10-25')).toMatch(/^[a-f0-9]{16}$/);
    expect(deletionCode('shh', '999', '2026-10-25')).toBe(deletionCode('shh', '999', '2026-10-25'));
  });

  it('deauthorize removes the connection by the account id', async () => {
    const res = await post('/api/instagram/deauthorize', { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '999' }) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(await count()).toBe(0);
  });

  it('deauthorize removes the connection by the app-scoped id', async () => {
    await post('/api/instagram/deauthorize', { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '111' }) });
    expect(await count()).toBe(0);
  });

  it('data deletion removes and answers url + confirmation_code', async () => {
    const res = await post('/api/instagram/data-deletion', { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '999' }) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.confirmation_code).toMatch(/^[a-f0-9]{16}$/);
    expect(body.url).toBe(`https://ads.example.com/api/instagram/data-deletion/status?code=${body.confirmation_code}`);
    expect(await count()).toBe(0);
  });

  it('status page is html and validates the code', async () => {
    const ok = await t.app.inject({ method: 'GET', url: '/api/instagram/data-deletion/status?code=0123456789abcdef' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toMatch(/^text\/html; charset=utf-8/);
    expect(ok.body).toContain('Os dados da conexão com o Instagram foram removidos do Kraken.');
    expect(ok.body).toContain('0123456789abcdef');
    const bad = await t.app.inject({ method: 'GET', url: '/api/instagram/data-deletion/status?code=%3Cscript%3E' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toContain('<script>');
  });

  it('forged signature is refused and deletes nothing', async () => {
    const res = await post('/api/instagram/deauthorize', { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '999' }, 'other') });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_signature' });
    expect((await post('/api/instagram/data-deletion', {})).statusCode).toBe(400);
    expect(await count()).toBe(1);
  });

  it('is off when the integration is not configured', async () => {
    const off = await createTestApp({ instagram: null });
    const res = await off.app.inject({
      method: 'POST', url: '/api/instagram/deauthorize', payload: 'signed_request=x', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(res.statusCode).toBe(404);
    await off.close();
  }, 30_000); // builds a second app: database, migrations and seed
});
