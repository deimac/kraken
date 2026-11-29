import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import { hashPassword } from '../auth/password';
import { deleteUserSessions } from '../auth/sessions';
import type { Db } from '../db/client';
import { partnerYoutubePlaylists, partners, sessions, users } from '../db/schema';
import { parse } from '../http/validation';
import { ensurePlayerUser } from '../player/account';
import { freeTvCode, hashTvCode } from '../player/code';
import { playlistIdFrom } from '../youtube/playlist';
import { visiblePartner } from './visible';

const DAY_MS = 86_400_000;
/** A TV counts as online if it looked for ads in this window (TVs poll every 15 s to 5 min). */
export const TV_ONLINE_MS = 15 * 60_000;
/** TVs not heard from in this long (unplugged, browser data cleared) drop off the list. */
const TV_LIST_DAYS = 30;
const TvParams = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const TvChange = z
  .object({ label: z.string().trim().max(40), youtube: z.boolean() })
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0);

const CODE_TTL_MS = 24 * 3_600_000;

const PlayerAccount = z.object({ password: z.string().min(8).max(200) }).strict();
const Settings = z
  .object({
    transition: z.enum(['fade', 'slide', 'cut']),
    transitionMs: z.number().int().min(0).max(3000),
    playerOpen: z.boolean(),
    refreshSeconds: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(300)]),
    shuffle: z.boolean(),
    // Before the first TV goes to YouTube mode: the partner confirms the account and the music licence are theirs.
    youtubeTermsAccepted: z.literal(true),
    breakEveryVideos: z.number().int().min(1).max(50),
    breakMaxItems: z.number().int().min(1).max(20),
  })
  .partial()
  .strict();
const MAX_PLAYLISTS = 20;
const Playlists = z
  .object({
    playlists: z.array(z.object({ url: z.string().trim().min(1).max(500), title: z.string().trim().max(80).default('') }).strict()).max(MAX_PLAYLISTS),
  })
  .strict();

// partnerId always comes from the session, never from the request.
export const partnerRoutes: FastifyPluginAsync<{ db: Db; playerHost?: string }> = async (app, { db, playerHost }) => {
  app.addHook('preHandler', requireRole('partner_user'));

  const playerOf = async (partnerId: string) =>
    (await db.select({ id: users.id }).from(users).where(and(eq(users.partnerId, partnerId), eq(users.role, 'player'))))[0];

  app.get('/api/partner', async (req) => {
    const [row] = await db.select().from(partners).where(eq(partners.id, req.user!.partnerId!));
    // Where the TVs open the player (PLAYER_HOST); null: the panel's own address.
    return { partner: visiblePartner(row!), playerOrigin: playerHost ? `https://${playerHost}` : null };
  });

  /**
   * New TV access code, valid for 24 hours and for any number of TVs in that time; replaces the previous one.
   * TVs already signed in stay signed in (see player-sessions/revoke). Shown once.
   */
  app.post('/api/partner/player-code', async (req) => {
    const partnerId = req.user!.partnerId!;
    // The partner's own previous code counts as free: it is replaced below.
    const code = await freeTvCode(async (hash) =>
      (await db.select({ id: partners.id }).from(partners).where(eq(partners.tvCodeHash, hash))).some((p) => p.id !== partnerId),
    );
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    await db.transaction(async (tx) => {
      await ensurePlayerUser(tx, partnerId);
      await tx
        .update(partners)
        .set({ tvCodeHash: hashTvCode(code), tvCodeExpiresAt: expiresAt, updatedAt: new Date() })
        .where(eq(partners.id, partnerId));
    });
    return { code, path: `/player/#${code}`, expiresAt };
  });

  /** Signs every TV of the partner out (e.g. after a code leaked); they need a new code to come back. */
  app.post('/api/partner/player-sessions/revoke', async (req, reply) => {
    const partnerId = req.user!.partnerId!;
    const [player] = await db.select({ id: users.id }).from(users).where(and(eq(users.partnerId, partnerId), eq(users.role, 'player')));
    if (player) await deleteUserSessions(db, player.id);
    await db.update(partners).set({ tvCodeHash: null, tvCodeExpiresAt: null, updatedAt: new Date() }).where(eq(partners.id, partnerId));
    return reply.code(204).send();
  });

  /** The partner's TVs: one per TV browser session still valid and heard from in the last 30 days. */
  app.get('/api/partner/tvs', async (req) => {
    const player = await playerOf(req.user!.partnerId!);
    if (!player) return { tvs: [] };
    const now = Date.now();
    const rows = await db
      .select({ id: sessions.id, label: sessions.label, youtube: sessions.youtube, userAgent: sessions.userAgent, connectedAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt })
      .from(sessions)
      .where(and(
        eq(sessions.userId, player.id),
        gt(sessions.expiresAt, new Date(now)),
        gt(sql`coalesce(${sessions.lastSeenAt}, ${sessions.createdAt})`, new Date(now - TV_LIST_DAYS * DAY_MS)),
      ))
      .orderBy(sql`${sessions.lastSeenAt} desc nulls last`, desc(sessions.createdAt));
    return { tvs: rows.map((r) => ({ ...r, online: Boolean(r.lastSeenAt && now - r.lastSeenAt.getTime() < TV_ONLINE_MS) })) };
  });

  app.patch('/api/partner/tvs/:id', async (req, reply) => {
    const params = parse(TvParams, req.params, reply);
    const body = params && parse(TvChange, req.body, reply);
    if (!params || !body) return reply;
    const partnerId = req.user!.partnerId!;
    if (body.youtube) {
      const [p] = await db.select({ termsAt: partners.youtubeTermsAcceptedAt }).from(partners).where(eq(partners.id, partnerId));
      if (!p!.termsAt) return reply.code(400).send({ error: 'youtube_terms_required' });
    }
    const player = await playerOf(partnerId);
    const change = { ...(body.label !== undefined ? { label: body.label || null } : {}), ...(body.youtube !== undefined ? { youtube: body.youtube } : {}) };
    const [tv] = player
      ? await db.update(sessions).set(change).where(and(eq(sessions.id, params.id), eq(sessions.userId, player.id))).returning({ id: sessions.id })
      : [];
    if (!tv) return reply.code(404).send({ error: 'not_found' });
    return reply.code(204).send();
  });

  /** Signs one TV out; it needs a new code (or direct access) to come back. */
  app.delete('/api/partner/tvs/:id', async (req, reply) => {
    const params = parse(TvParams, req.params, reply);
    if (!params) return reply;
    const player = await playerOf(req.user!.partnerId!);
    const [tv] = player
      ? await db.delete(sessions).where(and(eq(sessions.id, params.id), eq(sessions.userId, player.id))).returning({ id: sessions.id })
      : [];
    if (!tv) return reply.code(404).send({ error: 'not_found' });
    return reply.code(204).send();
  });

  app.get('/api/partner/users', async (req) => ({
    users: await db
      .select({ id: users.id, email: users.email, role: users.role })
      .from(users)
      .where(eq(users.partnerId, req.user!.partnerId!))
      .orderBy(asc(users.email)),
  }));

  app.patch('/api/partner/settings', async (req, reply) => {
    const parsed = parse(Settings, req.body, reply);
    if (!parsed) return reply;
    const { youtubeTermsAccepted, ...body } = parsed;
    const partnerId = req.user!.partnerId!;
    const [current] = await db.select({ termsAt: partners.youtubeTermsAcceptedAt }).from(partners).where(eq(partners.id, partnerId));
    const termsAt = current!.termsAt ?? (youtubeTermsAccepted ? new Date() : null);
    const [partner] = await db
      .update(partners)
      .set({ ...body, youtubeTermsAcceptedAt: termsAt, updatedAt: new Date() })
      .where(eq(partners.id, partnerId))
      .returning();
    return { partner: visiblePartner(partner!) };
  });

  app.get('/api/partner/youtube-playlists', async (req) => ({
    playlists: await db
      .select({ playlistId: partnerYoutubePlaylists.playlistId, title: partnerYoutubePlaylists.title })
      .from(partnerYoutubePlaylists)
      .where(eq(partnerYoutubePlaylists.partnerId, req.user!.partnerId!))
      .orderBy(asc(partnerYoutubePlaylists.position)),
  }));

  /** Replaces the whole list, in the order the TV plays it. Each entry is a YouTube address with `list=` or the id. */
  app.put('/api/partner/youtube-playlists', async (req, reply) => {
    const body = parse(Playlists, req.body, reply);
    if (!body) return reply;
    const partnerId = req.user!.partnerId!;
    const rows: { playlistId: string; title: string }[] = [];
    for (const [index, p] of body.playlists.entries()) {
      const playlistId = playlistIdFrom(p.url);
      if (!playlistId) return reply.code(400).send({ error: 'invalid_playlist', index });
      if (rows.some((r) => r.playlistId === playlistId)) return reply.code(400).send({ error: 'duplicate_playlist', index });
      rows.push({ playlistId, title: p.title });
    }
    await db.transaction(async (tx) => {
      await tx.delete(partnerYoutubePlaylists).where(eq(partnerYoutubePlaylists.partnerId, partnerId));
      if (rows.length) await tx.insert(partnerYoutubePlaylists).values(rows.map((r, position) => ({ ...r, partnerId, position })));
    });
    return { playlists: rows };
  });

  app.put('/api/partner/player-account', async (req, reply) => {
    const body = parse(PlayerAccount, req.body, reply);
    if (!body) return reply;
    const partnerId = req.user!.partnerId!;
    const [partner] = await db.select({ slug: partners.slug }).from(partners).where(eq(partners.id, partnerId));
    const loginName = `tv@${partner!.slug}`;
    const passwordHash = await hashPassword(body.password);
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.partnerId, partnerId), eq(users.role, 'player')));
    if (existing) {
      await db.update(users).set({ passwordHash, email: loginName, updatedAt: new Date() }).where(eq(users.id, existing.id));
      await deleteUserSessions(db, existing.id);
    } else {
      await db.insert(users).values({ email: loginName, passwordHash, role: 'player', partnerId });
    }
    return { login: loginName };
  });
};
