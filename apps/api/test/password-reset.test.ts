import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import type { Db } from '../src/db/client';
import { passwordResets, sessions, users } from '../src/db/schema';
import type { MailMessage, Mailer } from '../src/mail/mailer';
import { createTestDb } from './helpers/db';
import { createPartner, createUser, login } from './helpers/fixtures';

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
const sent: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void sent.push(m) };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const active = await createPartner(db, 'ativo');
  const inactive = await createPartner(db, 'inativo', 'inactive');
  await createUser(db, { email: 'admin@kraken.com', password: 'senha-admin-1', role: 'admin' });
  await createUser(db, { email: 'g@ativo.com', password: 'senha-antiga-1', role: 'partner_user', partnerId: active.id });
  await createUser(db, { email: 'g@inativo.com', password: 'senha-antiga-1', role: 'partner_user', partnerId: inactive.id });
  await createUser(db, { email: 'tv-ativo', password: 'senha-tv-1234', role: 'player', partnerId: active.id });
  app = await buildApp({ version: 't', db, mailer, publicUrl: 'https://ads.example.com' });
});
afterAll(async () => {
  await app.close();
  await close();
});
beforeEach(async () => {
  sent.length = 0;
  await db.delete(passwordResets);
});

// Each call from its own client address, so the per-IP limit only matters in the test about it.
let ip = 0;
const post = (url: string, payload: unknown, from = `10.0.0.${++ip % 250}`) =>
  app.inject({ method: 'POST', url, payload: payload as object, headers: { 'x-forwarded-for': from } });
const forgot = (email: string) => post('/api/auth/password/forgot', { email });
const reset = (token: string, password: string) => post('/api/auth/password/reset', { token, password });

async function linkFor(email: string): Promise<string> {
  expect((await forgot(email)).statusCode).toBe(204);
  await vi.waitFor(() => expect(sent.some((m) => m.to === email)).toBe(true));
  const text = sent.find((m) => m.to === email)!.text;
  return text.match(/https:\/\/ads\.example\.com\/redefinir-senha#(\S+)/)![1]!;
}

describe('forgot password', () => {
  it('e-mails a single-use link with the token in the fragment', async () => {
    const res = await forgot('  G@Ativo.com ');
    expect(res.statusCode).toBe(204);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.to).toBe('g@ativo.com');
    expect(sent[0]!.subject).toMatch(/Redefinir sua senha/);
    expect(sent[0]!.html).toContain('https://ads.example.com/redefinir-senha#');
    const [row] = await db.select().from(passwordResets);
    expect(row!.expiresAt.getTime() - Date.now()).toBeGreaterThan(55 * 60_000);
    // Only the hash is stored.
    const token = sent[0]!.text.match(/#(\S+)/)![1]!;
    expect(row!.id).not.toContain(token);
  });

  it('answers the same for unknown e-mails, TV accounts and inactive partners, and sends nothing', async () => {
    for (const email of ['nao@existe.com', 'tv-ativo', 'g@inativo.com']) {
      const res = await forgot(email);
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(0);
    expect(await db.select().from(passwordResets)).toHaveLength(0);
  });

  it('does not send a second link for the same account within two minutes', async () => {
    await linkFor('admin@kraken.com');
    expect((await forgot('admin@kraken.com')).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(1);
  });

  it('keeps only the latest link working', async () => {
    const first = await linkFor('g@ativo.com');
    await db.update(passwordResets).set({ createdAt: new Date(Date.now() - 3 * 60_000) });
    sent.length = 0;
    const second = await linkFor('g@ativo.com');
    expect((await reset(first, 'senha-nova-123')).json()).toEqual({ error: 'invalid_token' });
    expect((await reset(second, 'senha-nova-123')).statusCode).toBe(204);
    // Back to the original password for the other tests.
    await db.delete(passwordResets);
    sent.length = 0;
    expect((await reset(await linkFor('g@ativo.com'), 'senha-antiga-1')).statusCode).toBe(204);
  });

  it('limits requests per client address', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await post('/api/auth/password/forgot', { email: `x${i}@y.com` }, '10.9.9.9')).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 204)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('rejects malformed bodies', async () => {
    expect((await post('/api/auth/password/forgot', {})).statusCode).toBe(400);
    expect((await post('/api/auth/password/forgot', { email: 'a@b.com', extra: 1 })).statusCode).toBe(400);
  });
});

describe('reset password', () => {
  it('sets the new password, signs out every session and confirms by e-mail', async () => {
    const oldSession = await login(app, 'g@ativo.com', 'senha-antiga-1');
    const token = await linkFor('g@ativo.com');
    sent.length = 0;
    expect((await reset(token, 'senha-nova-123')).statusCode).toBe(204);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: oldSession } });
    expect(me.statusCode).toBe(401);
    await expect(login(app, 'g@ativo.com', 'senha-antiga-1')).rejects.toThrow();
    await login(app, 'g@ativo.com', 'senha-nova-123');
    await vi.waitFor(() => expect(sent.map((m) => m.subject)).toEqual(['Sua senha foi alterada — Kraken Ads']));

    // The link works once.
    expect((await reset(token, 'outra-senha-123')).json()).toEqual({ error: 'invalid_token' });

    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, 'g@ativo.com'));
    await db.delete(sessions).where(eq(sessions.userId, u!.id));
    await db.delete(passwordResets);
    sent.length = 0;
    expect((await reset(await linkFor('g@ativo.com'), 'senha-antiga-1')).statusCode).toBe(204);
  });

  it('refuses expired and unknown tokens', async () => {
    const token = await linkFor('admin@kraken.com');
    await db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await reset(token, 'senha-nova-123')).json()).toEqual({ error: 'invalid_token' });
    expect((await reset('x'.repeat(43), 'senha-nova-123')).statusCode).toBe(400);
    await login(app, 'admin@kraken.com', 'senha-admin-1');
  });

  it('requires a password of at least 8 characters', async () => {
    const token = await linkFor('admin@kraken.com');
    expect((await reset(token, 'curta')).json()).toMatchObject({ error: 'invalid_request' });
    // The token is still usable after a refused body.
    expect(await db.select().from(passwordResets)).toHaveLength(1);
  });
});

describe('without outgoing e-mail', () => {
  it('says recovery is unavailable', async () => {
    const plain = await buildApp({ version: 't', db });
    const res = await plain.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: 'admin@kraken.com' } });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'mail_unavailable' });
    await plain.close();
  });
});
