import { and, eq } from 'drizzle-orm';
import { hashPassword } from './auth/password';
import type { Db } from './db/client';
import { sessions, users } from './db/schema';

/**
 * Creates the admin from ADMIN_EMAIL/ADMIN_PASSWORD when it does not exist. An existing admin keeps its password,
 * unless `reset` (ADMIN_RESET_PASSWORD=true) asks to set it to ADMIN_PASSWORD; that also ends its open sessions.
 */
export async function ensureAdmin(
  db: Db,
  { email, password, reset = false }: { email: string; password: string; reset?: boolean },
): Promise<'created' | 'exists' | 'reset'> {
  if (password.length < 12) throw new Error('ADMIN_PASSWORD must have at least 12 characters');
  const normalized = email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.email, normalized));
  if (existing && !reset) return 'exists';
  if (existing) {
    if (existing.role !== 'admin') throw new Error('ADMIN_EMAIL belongs to a user who is not an admin');
    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash: await hashPassword(password) }).where(and(eq(users.id, existing.id), eq(users.role, 'admin')));
      await tx.delete(sessions).where(eq(sessions.userId, existing.id));
    });
    return 'reset';
  }
  await db.insert(users).values({ email: normalized, passwordHash: await hashPassword(password), role: 'admin' });
  return 'created';
}
