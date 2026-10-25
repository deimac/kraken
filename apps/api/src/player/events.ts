import { and, desc, eq, lt } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import { TV_COOKIE } from '../auth/plugin';
import { sessionIdFor } from '../auth/sessions';
import type { Db } from '../db/client';
import { sessions, tvEvents } from '../db/schema';
import { parse } from '../http/validation';

const MAX_PER_PARTNER = 100;

const Batch = z
  .object({
    events: z
      .array(
        z
          .object({
            kind: z.string().min(1).max(40),
            mediaId: z.uuid().optional(),
            detail: z.string().max(300).optional(),
            at: z.iso.datetime({ offset: true }),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

/**
 * What went wrong on the partner's TVs (videos that do not load, playback refused, stalls), so problems on a
 * device nobody can see from here can be diagnosed from the panel. Each event remembers which TV (session) sent
 * it; only the latest ones per partner are kept — a troubleshooting aid, not a record.
 */
export const tvEventRoutes: FastifyPluginAsync<{ db: Db }> = async (app, { db }) => {
  app.post('/api/player/events', { preHandler: requireRole('player') }, async (req, reply) => {
    const body = parse(Batch, req.body, reply);
    if (!body) return reply;
    const partnerId = req.user!.partnerId!;
    const token = req.cookies[TV_COOKIE];
    const sessionId = token ? sessionIdFor(token) : null;
    const userAgent = req.headers['user-agent']?.slice(0, 300) ?? null;
    await db.transaction(async (tx) => {
      await tx.insert(tvEvents).values(
        body.events.map((e) => ({ partnerId, sessionId, kind: e.kind, mediaId: e.mediaId, detail: e.detail, userAgent, at: new Date(e.at) })),
      );
      const [cut] = await tx
        .select({ id: tvEvents.id })
        .from(tvEvents)
        .where(eq(tvEvents.partnerId, partnerId))
        .orderBy(desc(tvEvents.id))
        .offset(MAX_PER_PARTNER - 1)
        .limit(1);
      if (cut) await tx.delete(tvEvents).where(and(eq(tvEvents.partnerId, partnerId), lt(tvEvents.id, cut.id)));
    });
    return reply.code(204).send();
  });

  app.get('/api/partner/tv-events', { preHandler: requireRole('partner_user') }, async (req) => {
    const rows = await db
      .select({
        kind: tvEvents.kind, detail: tvEvents.detail, mediaId: tvEvents.mediaId, at: tvEvents.at, userAgent: tvEvents.userAgent,
        tvId: tvEvents.sessionId, tvLabel: sessions.label,
      })
      .from(tvEvents)
      .leftJoin(sessions, eq(sessions.id, tvEvents.sessionId))
      .where(eq(tvEvents.partnerId, req.user!.partnerId!))
      .orderBy(desc(tvEvents.id))
      .limit(MAX_PER_PARTNER);
    return { events: rows };
  });
};

