import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { verifyPassword } from '../src/auth/password';
import { ensureAdmin } from '../src/bootstrap';
import type { Db } from '../src/db/client';
import { sessions, users } from '../src/db/schema';
import { createTestDb } from './helpers/db';

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(() => close());

it('creates the admin once and never overwrites its password', async () => {
  expect(await ensureAdmin(db, { email: ' Admin@Kraken.com ', password: 'primeira-senha-1' })).toBe('created');
  expect(await ensureAdmin(db, { email: 'admin@kraken.com', password: 'outra-senha-123' })).toBe('exists');
  const [u] = await db.select().from(users).where(eq(users.email, 'admin@kraken.com'));
  expect(u!.role).toBe('admin');
  expect(await verifyPassword(u!.passwordHash, 'primeira-senha-1')).toBe(true);
});

it('refuses passwords shorter than 12 characters', async () => {
  await expect(ensureAdmin(db, { email: 'x@kraken.com', password: 'curta' })).rejects.toThrow(
    'ADMIN_PASSWORD must have at least 12 characters',
  );
});

it('resets the admin password only when asked, and ends its sessions', async () => {
  await ensureAdmin(db, { email: 'reset@kraken.com', password: 'senha-antiga-123' });
  const [u] = await db.select().from(users).where(eq(users.email, 'reset@kraken.com'));
  await db.insert(sessions).values({ id: 'sessao-reset', userId: u!.id, expiresAt: new Date(Date.now() + 3600_000) });
  expect(await ensureAdmin(db, { email: 'Reset@Kraken.com', password: 'senha-nova-1234', reset: true })).toBe('reset');
  const [after] = await db.select().from(users).where(eq(users.id, u!.id));
  expect(await verifyPassword(after!.passwordHash, 'senha-nova-1234')).toBe(true);
  expect(await db.select().from(sessions).where(eq(sessions.userId, u!.id))).toHaveLength(0);
});

