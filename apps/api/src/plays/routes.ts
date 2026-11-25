import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import type { Db } from '../db/client';
import { campaignPartners, campaigns, media, plays } from '../db/schema';
import { parse } from '../http/validation';

const MAX_AGE_MS = 90 * 86_400_000;
const MAX_CLOCK_AHEAD_MS = 5 * 60_000;

const Batch = z
  .object({
    plays: z
      .array(
        z
          .object({ id: z.uuid(), campaignId: z.uuid(), mediaId: z.uuid(), playedAt: z.iso.datetime({ offset: true }) })
          .strict(),
      )
      .min(1)
      .max(200),
    // TV clock when the batch was sent: lets the server correct a TV whose clock is wrong.
    sentAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const playRoutes: FastifyPluginAsync<{ db: Db }> = async (app, { db }) => {
  app.post('/api/player/plays', { preHandler: requireRole('player') }, async (req, reply) => {
    const body = parse(Batch, req.body, reply);
    if (!body) return reply;
    const partnerId = req.user!.partnerId!;
    const mediaIds = [...new Set(body.plays.map((p) => p.mediaId))];
    const known = await db
      .select({
        id: media.id,
        campaignId: media.campaignId,
        mediaType: media.mediaType,
        owner: campaigns.partnerId,
        kind: campaigns.kind,
      })
      .from(media)
      .innerJoin(campaigns, eq(campaigns.id, media.campaignId))
      .where(inArray(media.id, mediaIds));
    const byId = new Map(known.map((m) => [m.id, m]));
    // Network campaigns count only on the partners they were sent to.
    const networkCampaigns = [...new Set(known.filter((m) => m.kind === 'network').map((m) => m.campaignId))];
    const networkIds = new Set(
      !networkCampaigns.length ? [] : (await db
        .select({ id: campaignPartners.campaignId })
        .from(campaignPartners)
        .where(and(eq(campaignPartners.partnerId, partnerId), inArray(campaignPartners.campaignId, networkCampaigns))))
        .map((r) => r.id),
    );
    const now = Date.now();
    const skew = body.sentAt ? now - new Date(body.sentAt).getTime() : 0;

    const accepted: string[] = [];
    const rejected: string[] = [];
    const rows: (typeof plays.$inferInsert)[] = [];
    for (const p of body.plays) {
      const m = byId.get(p.mediaId);
      const at = new Date(p.playedAt).getTime() + skew;
      const ok =
        m !== undefined &&
        m.campaignId === p.campaignId &&
        (m.owner === partnerId || m.kind === 'institutional' || (m.kind === 'network' && networkIds.has(m.campaignId))) &&
        at >= now - MAX_AGE_MS &&
        at <= now + MAX_CLOCK_AHEAD_MS;
      if (!ok) {
        rejected.push(p.id);
        continue;
      }
      accepted.push(p.id);
      rows.push({ id: p.id, campaignId: p.campaignId, partnerId, mediaId: p.mediaId, mediaType: m.mediaType, playedAt: new Date(at) });
    }
    // Resends are expected (the TV may have lost the response): duplicates are kept once.
    if (rows.length) await db.insert(plays).values(rows).onConflictDoNothing({ target: plays.id });
    // Rejected plays are dropped by the TV: keep a trace so lost insertions are visible.
    if (rejected.length) req.log.warn({ partnerId, rejected: rejected.length, skewMs: skew }, 'plays rejected');
    return { accepted, rejected };
  });
};
