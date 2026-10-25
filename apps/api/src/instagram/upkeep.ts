import { and, eq, lte } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { InstagramConfig } from '../config';
import type { Db } from '../db/client';
import { instagramConnections } from '../db/schema';
import { openToken, sealToken } from './crypto';
import { MetaError, refreshLongLived, type Fetch } from './graph';

export interface UpkeepResult {
  refreshed: number;
  reconnect: number;
  retry: number;
  skipped: number;
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** Renew when this close to expiry; Meta only renews tokens at least 24h old. */
const WINDOW = 14 * DAY;
const MIN_AGE = DAY;
const CHECK_EVERY = 12 * HOUR;
const RETRY_IN = HOUR;
/** How long a claimed row stays out of other runs (e.g. the old and new container during a deploy). */
const CLAIM = 15 * 60 * 1000;

const EXPIRED = 'A conexão expirou. Reconecte o Instagram.';
const REFUSED = 'O Instagram recusou a conexão. Reconecte a conta.';

type Outcome = keyof UpkeepResult;

/**
 * One pass over the connections due for a check: renews tokens close to expiry and flags the ones only the partner can
 * fix. A failed renewal never touches the stored token.
 */
export async function runInstagramUpkeep(db: Db, cfg: InstagramConfig, f: Fetch, now = new Date()): Promise<UpkeepResult> {
  const result: UpkeepResult = { refreshed: 0, reconnect: 0, retry: 0, skipped: 0 };
  const due = await db
    .select({ partnerId: instagramConnections.partnerId })
    .from(instagramConnections)
    .where(and(eq(instagramConnections.status, 'connected'), lte(instagramConnections.nextCheckAt, now)));
  for (const { partnerId } of due) {
    const outcome = await checkOne(db, cfg, f, partnerId, now);
    if (outcome) result[outcome]++;
  }
  return result;
}

async function checkOne(db: Db, cfg: InstagramConfig, f: Fetch, partnerId: string, now: Date): Promise<Outcome | null> {
  const later = (ms: number) => new Date(now.getTime() + ms);
  const mine = eq(instagramConnections.partnerId, partnerId);
  // Claim the row first, so two runs never renew the same token.
  const [row] = await db
    .update(instagramConnections)
    .set({ nextCheckAt: later(CLAIM) })
    .where(and(mine, eq(instagramConnections.status, 'connected'), lte(instagramConnections.nextCheckAt, now)))
    .returning();
  if (!row) return null;
  // Every write below applies only while the row still holds the token we read: a reconnect during the call to Meta wins.
  const unchanged = and(mine, eq(instagramConnections.tokenCiphertext, row.tokenCiphertext));

  const reconnect = async (lastError: string): Promise<Outcome> => {
    await db.update(instagramConnections).set({ status: 'needs_reconnect', lastError, updatedAt: now }).where(unchanged);
    return 'reconnect';
  };

  if (row.tokenExpiresAt <= now) return reconnect(EXPIRED);
  if (row.tokenExpiresAt.getTime() - now.getTime() > WINDOW || now.getTime() - row.tokenRefreshedAt.getTime() < MIN_AGE) {
    await db.update(instagramConnections).set({ nextCheckAt: later(CHECK_EVERY) }).where(unchanged);
    return 'skipped';
  }
  try {
    const fresh = await refreshLongLived(openToken(cfg.tokenKey, row.tokenCiphertext), f);
    await db
      .update(instagramConnections)
      .set({
        tokenCiphertext: sealToken(cfg.tokenKey, fresh.accessToken),
        tokenExpiresAt: later(fresh.expiresIn * 1000),
        tokenRefreshedAt: now,
        status: 'connected',
        lastError: null,
        nextCheckAt: later(CHECK_EVERY),
        updatedAt: now,
      })
      .where(unchanged);
    return 'refreshed';
  } catch (err) {
    if (err instanceof MetaError && err.kind === 'terminal') return reconnect(REFUSED);
    // Network trouble, Meta down, rate limits: not the partner's problem; try again in an hour.
    await db.update(instagramConnections).set({ nextCheckAt: later(RETRY_IN) }).where(unchanged);
    return 'retry';
  }
}

/** Runs the upkeep now and then every hour; returns stop(). A failed pass is logged and never stops the API. */
export function startInstagramUpkeep(log: FastifyBaseLogger, db: Db, cfg: InstagramConfig, f: Fetch): () => void {
  const tick = () =>
    runInstagramUpkeep(db, cfg, f)
      .then((result) => {
        if (result.refreshed || result.reconnect || result.retry) log.info({ result }, 'instagram upkeep');
      })
      .catch((err: unknown) => log.error({ err: err instanceof Error ? err.message : 'unknown' }, 'instagram upkeep failed'));
  void tick();
  const timer = setInterval(tick, HOUR);
  timer.unref();
  return () => clearInterval(timer);
}
