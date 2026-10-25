import { eq } from 'drizzle-orm';
import type { InstagramConfig } from '../config';
import type { Db } from '../db/client';
import { krakenPlans, partners } from '../db/schema';

export type Availability = { available: true } | { available: false; reason: 'nao_configurado' | 'plano' };

/** A partner may connect Instagram when the integration is configured and its Kraken plan includes Instagram Stories. */
export async function instagramAvailability(db: Db, partnerId: string, cfg: InstagramConfig | null): Promise<Availability> {
  if (!cfg) return { available: false, reason: 'nao_configurado' };
  const [row] = await db
    .select({ instagramStories: krakenPlans.instagramStories })
    .from(partners)
    .leftJoin(krakenPlans, eq(krakenPlans.id, partners.krakenPlanId))
    .where(eq(partners.id, partnerId));
  return row?.instagramStories ? { available: true } : { available: false, reason: 'plano' };
}
