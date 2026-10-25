import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, ne, or } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import type { InstagramConfig } from '../config';
import type { Db } from '../db/client';
import { isUniqueViolation } from '../db/errors';
import { instagramConnections } from '../db/schema';
import { instagramAvailability } from './availability';
import { sealToken } from './crypto';
import { deletionCode, parseSignedRequest } from './signed-request';
import { MetaError, SCOPES, authorizeUrl, cleanCode, exchangeCode, exchangeLongLived, getProfile, type Fetch } from './graph';

export interface InstagramDeps {
  config: InstagramConfig | null;
  fetch: Fetch;
  cookieSecure: boolean;
}

const STATE_COOKIE = 'kraken_ig_state';
const STATE_PATH = '/api/partner/instagram';
const SETTINGS = '/parceiro/configuracoes';
const PROFESSIONAL = new Set(['BUSINESS', 'MEDIA_CREATOR']);
const HOUR = 3600 * 1000;

const CallbackQuery = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() });

type Motivo = 'estado_invalido' | 'permissao_publicacao' | 'conta_nao_profissional' | 'ja_conectada' | 'plano_sem_instagram' | 'falha_meta';

const back = (reply: FastifyReply, result: 'ok' | 'cancelado' | Motivo) =>
  reply.redirect(result === 'ok' || result === 'cancelado' ? `${SETTINGS}?instagram=${result}` : `${SETTINGS}?instagram=erro&motivo=${result}`);

/** The state cookie is "<state>.<user id>": the login only completes for the user who started it, with the state Meta returned. */
function sameState(cookie: string | undefined, query: string | undefined, userId: string): boolean {
  if (!cookie || !query) return false;
  const dot = cookie.lastIndexOf('.');
  if (dot < 0 || cookie.slice(dot + 1) !== userId) return false;
  const a = Buffer.from(cookie.slice(0, dot));
  const b = Buffer.from(query);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The partner connects the brand's Instagram (Instagram Login) from Configurações. The token is stored encrypted and
 * never leaves the API; upkeep.ts keeps it renewed.
 */
export const instagramPartnerRoutes: FastifyPluginAsync<{ db: Db; deps: InstagramDeps }> = async (app, { db, deps }) => {
  app.addHook('preHandler', requireRole('partner_user'));

  app.get('/api/partner/instagram', async (req) => {
    const partnerId = req.user!.partnerId!;
    const availability = await instagramAvailability(db, partnerId, deps.config);
    const [row] =
      deps.config === null
        ? []
        : await db
            .select({
              username: instagramConnections.username,
              accountType: instagramConnections.accountType,
              status: instagramConnections.status,
              expiresAt: instagramConnections.tokenExpiresAt,
              lastError: instagramConnections.lastError,
              connectedAt: instagramConnections.connectedAt,
            })
            .from(instagramConnections)
            .where(eq(instagramConnections.partnerId, partnerId));
    return { ...availability, connection: row ?? null };
  });

  app.get('/api/partner/instagram/connect', async (req, reply) => {
    const availability = await instagramAvailability(db, req.user!.partnerId!, deps.config);
    if (!availability.available) {
      return availability.reason === 'nao_configurado'
        ? reply.code(404).send({ error: 'not_configured' })
        : reply.code(403).send({ error: 'plano_sem_instagram' });
    }
    const state = randomBytes(32).toString('base64url');
    reply.setCookie(STATE_COOKIE, `${state}.${req.user!.id}`, {
      path: STATE_PATH, httpOnly: true, sameSite: 'lax', secure: deps.cookieSecure, maxAge: 10 * 60,
    });
    return reply.redirect(authorizeUrl(deps.config!, state));
  });

  app.get('/api/partner/instagram/callback', async (req, reply) => {
    const query = CallbackQuery.safeParse(req.query);
    const expected = req.cookies[STATE_COOKIE];
    // The state is single use: whatever happens next, a replay of this callback fails.
    reply.clearCookie(STATE_COOKIE, { path: STATE_PATH });
    if (!query.success || !sameState(expected, query.data.state, req.user!.id)) return back(reply, 'estado_invalido');
    if (query.data.error) return back(reply, query.data.error === 'access_denied' ? 'cancelado' : 'falha_meta');
    if (!query.data.code) return back(reply, 'estado_invalido');

    const partnerId = req.user!.partnerId!;
    // The plan may have changed while the partner was on Instagram.
    if (!(await instagramAvailability(db, partnerId, deps.config)).available) return back(reply, 'plano_sem_instagram');
    const cfg = deps.config!;

    try {
      const short = await exchangeCode(cfg, cleanCode(query.data.code), deps.fetch);
      if (!short.permissions.includes(SCOPES[1])) return back(reply, 'permissao_publicacao');
      const long = await exchangeLongLived(cfg, short.accessToken, deps.fetch);
      const profile = await getProfile(long.accessToken, deps.fetch);
      if (!PROFESSIONAL.has(profile.accountType)) return back(reply, 'conta_nao_profissional');

      const [taken] = await db
        .select({ partnerId: instagramConnections.partnerId })
        .from(instagramConnections)
        .where(and(eq(instagramConnections.igUserId, profile.userId), ne(instagramConnections.partnerId, partnerId)));
      if (taken) return back(reply, 'ja_conectada');

      const now = new Date();
      const values = {
        igUserId: profile.userId,
        igAppUserId: short.userId,
        username: profile.username,
        accountType: profile.accountType,
        tokenCiphertext: sealToken(cfg.tokenKey, long.accessToken),
        tokenExpiresAt: new Date(now.getTime() + long.expiresIn * 1000),
        tokenRefreshedAt: now,
        status: 'connected' as const,
        lastError: null,
        nextCheckAt: new Date(now.getTime() + 12 * HOUR),
        connectedByUserId: req.user!.id,
        connectedAt: now,
        updatedAt: now,
      };
      await db
        .insert(instagramConnections)
        .values({ partnerId, ...values })
        .onConflictDoUpdate({ target: instagramConnections.partnerId, set: values });
      return back(reply, 'ok');
    } catch (err) {
      if (err instanceof MetaError) {
        req.log.warn({ partnerId, kind: err.kind, code: err.code }, 'instagram connect failed');
        return back(reply, 'falha_meta');
      }
      // Another partner connected the same account between the check and the insert.
      if (isUniqueViolation(err)) return back(reply, 'ja_conectada');
      throw err;
    }
  });

  app.post('/api/partner/instagram/disconnect', async (req) => {
    // Instagram Login has no revoke endpoint: the partner can also remove the app in Instagram's settings.
    await db.delete(instagramConnections).where(eq(instagramConnections.partnerId, req.user!.partnerId!));
    return { ok: true };
  });
};

const SignedBody = z.object({ signed_request: z.string().min(1) });
const StatusQuery = z.object({ code: z.string().regex(/^[a-f0-9]{16}$/) });

const statusPage = (code: string) => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kraken Ads</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 560px; margin: 48px auto; padding: 0 16px">
<h1>Kraken Ads</h1>
<p>Os dados da conexão com o Instagram foram removidos do Kraken.</p>
<p>Código de confirmação: <strong>${code}</strong></p>
</body></html>`;

/**
 * Callbacks registered in the Meta app: deauthorize (the user removed the app on Instagram) and data deletion. Public,
 * no session: Meta calls them server to server and they are authenticated by the signed_request.
 */
export const instagramMetaRoutes: FastifyPluginAsync<{ db: Db; deps: InstagramDeps }> = async (app, { db, deps }) => {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  /** The Instagram user Meta is talking about, after checking the signature; null when the request is refused. */
  const signedUser = (body: unknown, reply: FastifyReply): string | null => {
    const parsed = SignedBody.safeParse(body);
    const user = parsed.success ? parseSignedRequest(parsed.data.signed_request, deps.config!.appSecret) : null;
    if (!user) reply.code(400).send({ error: 'invalid_signature' });
    return user?.userId ?? null;
  };
  const forget = (userId: string) =>
    db.delete(instagramConnections).where(or(eq(instagramConnections.igUserId, userId), eq(instagramConnections.igAppUserId, userId)));

  app.post('/api/instagram/deauthorize', async (req, reply) => {
    if (!deps.config) return reply.code(404).send({ error: 'not_found' });
    const userId = signedUser(req.body, reply);
    if (!userId) return reply;
    await forget(userId);
    return { ok: true };
  });

  app.post('/api/instagram/data-deletion', async (req, reply) => {
    if (!deps.config) return reply.code(404).send({ error: 'not_found' });
    const userId = signedUser(req.body, reply);
    if (!userId) return reply;
    await forget(userId);
    const code = deletionCode(deps.config.appSecret, userId, new Date().toISOString().slice(0, 10));
    return { url: `${deps.config.publicUrl}/api/instagram/data-deletion/status?code=${code}`, confirmation_code: code };
  });

  app.get('/api/instagram/data-deletion/status', async (req, reply) => {
    if (!deps.config) return reply.code(404).send({ error: 'not_found' });
    const query = StatusQuery.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'invalid_request' });
    return reply.type('text/html; charset=utf-8').send(statusPage(query.data.code));
  });
};
