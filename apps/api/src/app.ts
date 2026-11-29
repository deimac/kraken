import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { passwordResetRoutes } from './auth/password-reset';
import { registerAuth } from './auth/plugin';
import { adminCampaignRoutes } from './campaigns/admin-routes';
import { campaignRoutes } from './campaigns/routes';
import { networkRoutes } from './feeds/admin-routes';
import { catalogRoutes } from './catalog/routes';
import type { Db } from './db/client';
import type { InstagramConfig, MailConfig } from './config';
import { createMailer, type Mailer } from './mail/mailer';
import { healthRoutes } from './health';
import { instagramMetaRoutes, instagramPartnerRoutes, type InstagramDeps } from './instagram/routes';
import { mediaRoutes } from './media/routes';
import { krakenPlanRoutes } from './kraken-plans/routes';
import { registerCsrfGuard } from './http/csrf';
import type { UploadLimits } from './media/upload';
import { adminPartnerRoutes } from './partners/admin-routes';
import { houseRoutes } from './house/routes';
import { partnerRoutes } from './partners/partner-routes';
import { playerRoutes } from './player/routes';
import { dashboardRoutes } from './dashboard/routes';
import { tvEventRoutes } from './player/events';
import { playRoutes } from './plays/routes';
import { publicRoutes } from './public/routes';
import { reportRoutes } from './reports/routes';
import { registerStatic } from './static';
import type { LocalStorage } from './storage/local';
import { createTvOptimizer, type TvOptimizer } from './media/tv-optimize';

export interface AppOptions {
  version: string;
  logger?: FastifyServerOptions['logger'];
  webDir?: string;
  playerDir?: string;
  /** Host name whose pages all go to the player (see static.ts). */
  playerHost?: string;
  db?: Db;
  cookieSecure?: boolean;
  storage?: LocalStorage;
  uploadLimits?: UploadLimits;
  /** ffmpeg binary: when set, uploaded videos also get a TV-optimized copy (see media/tv-optimize.ts). */
  ffmpeg?: string | null;
  /** Instagram integration (instagram/): null or absent turns it off. */
  instagram?: InstagramConfig | null;
  /** Outgoing e-mail (password recovery…): null or absent turns it off. */
  mail?: MailConfig | null;
  /** Replaces the mailer built from `mail`; tests inject a fake. */
  mailer?: Mailer;
  /** Public address of Kraken, used in the links of e-mails. */
  publicUrl?: string | null;
  /** HTTP client for Meta; tests inject a fake. */
  fetch?: typeof fetch;
}

declare module 'fastify' {
  interface FastifyInstance {
    tvOptimizer?: TvOptimizer;
  }
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  // Behind Coolify's Traefik: take the client IP from X-Forwarded-For.
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true });
  app.setErrorHandler((err: { statusCode?: number }, req, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) {
      req.log.error({ err }, 'request failed');
      return reply.code(500).send({ error: 'internal' });
    }
    return reply.code(status).send({ error: 'invalid_request' });
  });
  await app.register(healthRoutes, { version: opts.version, db: opts.db });
  if (opts.db) {
    registerCsrfGuard(app);
    await registerAuth(app, { db: opts.db, cookieSecure: opts.cookieSecure ?? false });
    const mailer = opts.mailer ?? (opts.mail ? createMailer(opts.mail, app.log) : null);
    await app.register(passwordResetRoutes, { db: opts.db, mailer, publicUrl: opts.publicUrl ?? null });
    await app.register(adminPartnerRoutes, { db: opts.db });
    await app.register(krakenPlanRoutes, { db: opts.db });
    await app.register(partnerRoutes, { db: opts.db, playerHost: opts.playerHost });
    await app.register(catalogRoutes, { db: opts.db });
    await app.register(publicRoutes, { db: opts.db, cookieSecure: opts.cookieSecure ?? false });
    await app.register(dashboardRoutes, { db: opts.db });
    await app.register(tvEventRoutes, { db: opts.db, version: opts.version });
    await app.register(playerRoutes, { db: opts.db, cookieSecure: opts.cookieSecure ?? false, version: opts.version });
    await app.register(playRoutes, { db: opts.db });
    await app.register(reportRoutes, { db: opts.db });
    const instagram: InstagramDeps = { config: opts.instagram ?? null, fetch: opts.fetch ?? fetch, cookieSecure: opts.cookieSecure ?? false };
    await app.register(instagramPartnerRoutes, { db: opts.db, deps: instagram });
    await app.register(instagramMetaRoutes, { db: opts.db, deps: instagram });
    await app.register(multipart, { limits: { fileSize: opts.uploadLimits?.maxVideoBytes, files: 1, fields: 10 } });
    const tvOptimizer = opts.storage && opts.ffmpeg
      ? createTvOptimizer({ db: opts.db, storage: opts.storage, ffmpeg: opts.ffmpeg, log: app.log })
      : undefined;
    app.decorate('tvOptimizer', tvOptimizer);
    await app.register(campaignRoutes, { db: opts.db, storage: opts.storage, uploadLimits: opts.uploadLimits, tvOptimizer });
    await app.register(adminCampaignRoutes, { db: opts.db, storage: opts.storage, uploadLimits: opts.uploadLimits, tvOptimizer });
    await app.register(houseRoutes, { db: opts.db, storage: opts.storage, uploadLimits: opts.uploadLimits, tvOptimizer });
    const sync = opts.storage && opts.uploadLimits
      ? { storage: opts.storage, limits: opts.uploadLimits, fetch: opts.fetch ?? fetch, tvOptimizer }
      : undefined;
    await app.register(networkRoutes, { db: opts.db, sync });
    if (opts.storage) await app.register(mediaRoutes, { db: opts.db, storage: opts.storage });
  }
  await registerStatic(app, { webDir: opts.webDir, playerDir: opts.playerDir, playerHost: opts.playerHost });
  return app;
}
