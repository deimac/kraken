import { and, asc, eq, gt, isNull, lt, or } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import { LOGIN_RATE_LIMIT, LoginBody, TV_COOKIE, checkCredentials, setSessionCookie } from '../auth/plugin';
import { createSession, deleteSession, renewSession, sessionIdFor } from '../auth/sessions';
import { listEligible } from '../campaigns/eligibility';
import type { Db } from '../db/client';
import { partnerYoutubePlaylists, partners, sessions, users } from '../db/schema';
import { parse } from '../http/validation';
import { ensurePlayerUser } from './account';
import { TV_CODECS } from '../media/tv-optimize';
import { hashTvCode } from './code';

const CodeBody = z.object({ code: z.string().min(8).max(40) }).strict();
const OpenBody = z.object({ slug: z.string().trim().toLowerCase().min(1).max(60).optional() }).strict();

export const playerRoutes: FastifyPluginAsync<{ db: Db; cookieSecure: boolean; version?: string }> = async (app, { db, cookieSecure, version }) => {
  app.post('/api/player/login', { config: { rateLimit: LOGIN_RATE_LIMIT } }, async (req, reply) => {
    const body = parse(LoginBody, req.body, reply);
    if (!body) return reply;
    const user = await checkCredentials(db, body.email, body.password);
    if (!user) return reply.code(401).send({ error: 'invalid_credentials' });
    if (user.role !== 'player') return reply.code(403).send({ error: 'not_tv_account' });
    const { token, expiresAt } = await createSession(db, user);
    setSessionCookie(reply, token, expiresAt, cookieSecure, TV_COOKIE);
    return { user };
  });

  // Sign in with the TV access code generated in the panel (no user or password to type on the TV).
  app.post('/api/player/code-login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(CodeBody, req.body, reply);
    if (!body) return reply;
    const [user] = await db
      .select({ id: users.id, email: users.email, role: users.role, partnerId: users.partnerId, advertiserId: users.advertiserId })
      .from(partners)
      .innerJoin(users, and(eq(users.partnerId, partners.id), eq(users.role, 'player')))
      .where(and(eq(partners.tvCodeHash, hashTvCode(body.code)), gt(partners.tvCodeExpiresAt, new Date()), eq(partners.status, 'active')));
    if (!user) return reply.code(401).send({ error: 'invalid_code' });
    const { token, expiresAt } = await createSession(db, user);
    setSessionCookie(reply, token, expiresAt, cookieSecure, TV_COOKIE);
    return { user };
  });

  // Direct access (partner opted in): the TV only needs its address, /player/<slug> — or just /player/ while
  // a single establishment has it on.
  app.post('/api/player/open-login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(OpenBody, req.body, reply);
    if (!body) return reply;
    const open = await db
      .select({ id: partners.id })
      .from(partners)
      .where(and(body.slug ? eq(partners.slug, body.slug) : undefined, eq(partners.playerOpen, true), eq(partners.status, 'active')))
      .limit(2);
    const p = open.length === 1 ? open[0]! : null;
    if (!p) return reply.code(403).send({ error: 'direct_access_off' });
    const user = await ensurePlayerUser(db, p.id);
    const { token, expiresAt } = await createSession(db, user);
    setSessionCookie(reply, token, expiresAt, cookieSecure, TV_COOKIE);
    return { user };
  });

  app.post('/api/player/logout', async (req, reply) => {
    const token = req.cookies[TV_COOKIE];
    if (token) await deleteSession(db, token);
    reply.clearCookie(TV_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/api/player/me', { preHandler: requireRole('player') }, async (req) => ({ user: req.user }));

  app.get('/api/player/manifest', { preHandler: requireRole('player') }, async (req, reply) => {
    const partnerId = req.user!.partnerId!;
    const [p] = await db
      .select({
        name: partners.name,
        weightLow: partners.weightLow,
        weightMedium: partners.weightMedium,
        weightHigh: partners.weightHigh,
        transition: partners.transition,
        transitionMs: partners.transitionMs,
        refreshSeconds: partners.refreshSeconds,
        shuffle: partners.shuffle,
        breakEveryVideos: partners.breakEveryVideos,
        breakMaxItems: partners.breakMaxItems,
      })
      .from(partners)
      .where(eq(partners.id, partnerId));
    // TVs stay on for months: keep their session alive while they keep polling.
    const token = req.cookies[TV_COOKIE];
    if (token) {
      const renewed = await renewSession(db, token);
      if (renewed) setSessionCookie(reply, token, renewed, cookieSecure, TV_COOKIE);
    }
    // "TV online" on the dashboard and in the TV list; written at most once a minute per partner and per TV.
    // Never let it break the manifest.
    try {
      const minuteAgo = new Date(Date.now() - 60_000);
      await db
        .update(partners)
        .set({ tvLastSeenAt: new Date() })
        .where(and(eq(partners.id, partnerId), or(isNull(partners.tvLastSeenAt), lt(partners.tvLastSeenAt, minuteAgo))));
      if (token) {
        await db
          .update(sessions)
          .set({ lastSeenAt: new Date(), userAgent: req.headers['user-agent']?.slice(0, 300) ?? null })
          .where(and(eq(sessions.id, sessionIdFor(token)), or(isNull(sessions.lastSeenAt), lt(sessions.lastSeenAt, minuteAgo))));
      }
    } catch (err) {
      req.log.warn({ err, partnerId }, 'tv heartbeat not recorded');
    }
    const items = await listEligible(db, partnerId);
    // YouTube mode is per TV: only the TVs the partner switched on get the playlists.
    const [tv] = token ? await db.select({ youtube: sessions.youtube }).from(sessions).where(eq(sessions.id, sessionIdFor(token))) : [];
    const playlists = tv?.youtube
      ? await db
        .select({ id: partnerYoutubePlaylists.playlistId })
        .from(partnerYoutubePlaylists)
        .where(eq(partnerYoutubePlaylists.partnerId, partnerId))
        .orderBy(asc(partnerYoutubePlaylists.position))
      : [];
    return {
      partner: {
        name: p!.name,
        weights: { low: p!.weightLow, medium: p!.weightMedium, high: p!.weightHigh },
        transition: p!.transition,
        transitionMs: p!.transitionMs,
        refreshSeconds: p!.refreshSeconds,
        shuffle: p!.shuffle,
      },
      items: items.map(({ media: { tvReady, tvVersion, posterReady, card, ...m }, ...i }) => ({
        ...i,
        media: {
          ...m,
          ...(card ? { card } : {}),
          url: `/api/media/${m.id}`,
          ...(tvReady ? { tvUrl: `/api/media/${m.id}/tv?v=${tvVersion}` } : {}),
          ...(posterReady ? { posterUrl: `/api/media/${m.id}/poster` } : {}),
        },
      })),
      // Every tvUrl shares these codecs: the player may append them back to back into one MediaSource buffer.
      tvCodecs: TV_CODECS,
      // YouTube mode: the TV plays these playlists in the official player and breaks for ads between videos.
      ...(playlists.length
        ? { youtube: { playlists: playlists.map((pl) => pl.id), breakEveryVideos: p!.breakEveryVideos, breakMaxItems: p!.breakMaxItems } }
        : {}),
      generatedAt: new Date().toISOString(),
      version,
    };
  });
};
