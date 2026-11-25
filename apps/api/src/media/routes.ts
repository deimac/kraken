import { stat } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import type { SessionUser } from '../auth/sessions';
import { listEligible } from '../campaigns/eligibility';
import type { Db } from '../db/client';
import { ROLES, campaigns, media, type CampaignKind } from '../db/schema';
import { parse } from '../http/validation';
import type { LocalStorage } from '../storage/local';

const IdParams = z.object({ id: z.uuid() });
type Variant = 'original' | 'tv' | 'poster';

function canRead(user: SessionUser, m: { partnerId: string | null }, advertiserId: string | null, kind: CampaignKind): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'advertiser') return advertiserId !== null && advertiserId === user.advertiserId;
  // TVs may play network media (eligibility checked above); partner users never see it.
  if (kind === 'network') return user.role === 'player';
  // partner users and players: own partner's media, plus Kraken Ads institutional media
  return m.partnerId === null || m.partnerId === user.partnerId;
}

export const mediaRoutes: FastifyPluginAsync<{ db: Db; storage: LocalStorage }> = async (app, { db, storage }) => {
  async function serve(req: FastifyRequest, reply: FastifyReply, variant: Variant) {
    const params = parse(IdParams, req.params, reply);
    if (!params) return reply;
    const [row] = await db
      .select({ m: media, advertiserId: campaigns.advertiserId, kind: campaigns.kind })
      .from(media)
      .innerJoin(campaigns, eq(campaigns.id, media.campaignId))
      .where(eq(media.id, params.id));
    if (row && req.user!.role === 'player') {
      // TVs may only download what they are allowed to play right now.
      const eligible = await listEligible(db, req.user!.partnerId!);
      if (!eligible.some((i) => i.media.id === row.m.id)) return reply.code(404).send({ error: 'not_found' });
    }
    if (!row || !canRead(req.user!, row.m, row.advertiserId, row.kind)) return reply.code(404).send({ error: 'not_found' });
    const m = row.m;
    const key = variant === 'original' ? m.storageKey : variant === 'tv' ? m.tvKey : m.posterKey;
    if (!key) return reply.code(404).send({ error: 'not_found' });
    const mime = variant === 'poster' ? 'image/jpeg' : m.mime;
    const size = variant === 'original' ? m.sizeBytes : await stat(storage.pathOf(key)).then((s) => s.size, () => null);
    if (size === null) return reply.code(404).send({ error: 'not_found' });
    // The TV copy and poster are derived from the original: same content hash, distinct tag per variant.
    const etag = `"${m.sha256}${variant === 'original' ? '' : `-${variant}-${key.split('/').pop()}`}"`;
    reply
      .header('content-type', mime)
      .header('accept-ranges', 'bytes')
      .header('etag', etag)
      .header('cache-control', 'private, max-age=31536000, immutable');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();

    const range = req.headers.range;
    if (!range) {
      reply.header('content-length', size);
      return reply.send(storage.createReadStream(key));
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    let start = -1;
    let end = -1;
    if (match && (match[1] !== '' || match[2] !== '')) {
      if (match[1] === '') {
        start = Math.max(0, size - Number(match[2]));
        end = size - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
      }
    }
    if (start < 0 || start > end || start >= size) {
      return reply.code(416).header('content-range', `bytes */${size}`).send();
    }
    reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`).header('content-length', end - start + 1);
    return reply.send(storage.createReadStream(key, { start, end }));
  }

  const guard = { preHandler: requireRole(...ROLES) };
  app.get('/api/media/:id', guard, (req, reply) => serve(req, reply, 'original'));
  app.get('/api/media/:id/tv', guard, (req, reply) => serve(req, reply, 'tv'));
  app.get('/api/media/:id/poster', guard, (req, reply) => serve(req, reply, 'poster'));
};
