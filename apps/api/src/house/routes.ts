import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../auth/guard';
import { PIECE, changePiece, sendPieceResult } from '../campaigns/routes';
import type { Db } from '../db/client';
import { FREQUENCY_LEVELS, MEDIA_ORDERS, campaigns, media, plays } from '../db/schema';
import { parse } from '../http/validation';
import { addPiece } from '../media/pieces';
import type { TvOptimizer } from '../media/tv-optimize';
import { receiveUpload, uploadRateLimit, type UploadLimits } from '../media/upload';
import type { LocalStorage } from '../storage/local';

const MediaParams = z.object({ id: z.uuid() });
const MediaQuery = z.object({ displaySeconds: z.string().optional() });
const Settings = z
  .object({ active: z.boolean(), frequencyLevel: z.enum(FREQUENCY_LEVELS), mediaOrder: z.enum(MEDIA_ORDERS) })
  .partial()
  .strict();
const Move = z.object({ direction: z.enum(['up', 'down']) }).strict();

const DEFAULTS = { active: true, frequencyLevel: 'medium' as const, mediaOrder: 'random' as const };
/** House media have no period: they stay on until the partner pauses or removes them. */
const FOREVER = new Date('2100-01-01T00:00:00Z');

type House = typeof campaigns.$inferSelect;

/**
 * The partner's own media ("Minhas Mídias"): as many as it wants, always approved, playing alongside the
 * subscriptions as one more group in the TV queue, with the frequency and order the partner chooses.
 */
export const houseRoutes: FastifyPluginAsync<{ db: Db; storage?: LocalStorage; uploadLimits?: UploadLimits; tvOptimizer?: TvOptimizer }> = async (
  app,
  { db, storage, uploadLimits, tvOptimizer },
) => {
  app.addHook('preHandler', requireRole('partner_user'));

  const find = async (partnerId: string): Promise<House | undefined> =>
    (await db.select().from(campaigns).where(and(eq(campaigns.partnerId, partnerId), eq(campaigns.kind, 'house'))))[0];

  /** One house campaign per partner, created on first use. */
  async function ensure(partnerId: string): Promise<House> {
    await db
      .insert(campaigns)
      .values({
        kind: 'house', partnerId, name: 'Mídias do estabelecimento', startsAt: new Date(), endsAt: FOREVER,
        status: 'active', frequencyLevel: DEFAULTS.frequencyLevel, mediaOrder: DEFAULTS.mediaOrder, paymentStatus: 'paid',
      })
      .onConflictDoNothing();
    return (await find(partnerId))!;
  }

  const view = (h: House | undefined) =>
    h ? { active: h.status === 'active', frequencyLevel: h.frequencyLevel, mediaOrder: h.mediaOrder } : DEFAULTS;

  const listMedia = (houseId: string) =>
    db
      .select({ ...PIECE, position: media.position })
      .from(media)
      .where(and(eq(media.campaignId, houseId), ne(media.status, 'removed')))
      .orderBy(sql`${media.position} asc nulls last`, asc(media.createdAt), asc(media.id));

  app.get('/api/partner/house', async (req) => {
    const house = await find(req.user!.partnerId!);
    if (!house) return { house: DEFAULTS, media: [], totalPlays: 0 };
    const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(plays).where(eq(plays.campaignId, house.id));
    return { house: view(house), media: await listMedia(house.id), totalPlays: total?.n ?? 0 };
  });

  app.patch('/api/partner/house', async (req, reply) => {
    const body = parse(Settings, req.body, reply);
    if (!body) return reply;
    const house = await ensure(req.user!.partnerId!);
    const [row] = await db
      .update(campaigns)
      .set({
        ...(body.active !== undefined ? { status: body.active ? 'active' : 'paused' } : {}),
        ...(body.frequencyLevel ? { frequencyLevel: body.frequencyLevel } : {}),
        ...(body.mediaOrder ? { mediaOrder: body.mediaOrder } : {}),
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, house.id))
      .returning();
    return { house: view(row) };
  });

  app.post('/api/partner/house/media', { config: uploadRateLimit(uploadLimits) }, async (req, reply) => {
    const query = parse(MediaQuery, req.query, reply);
    if (!query) return reply;
    if (!storage || !uploadLimits) return reply.code(503).send({ error: 'storage_unavailable' });
    const house = await ensure(req.user!.partnerId!);
    const upload = await receiveUpload(req, storage, uploadLimits);
    if (!upload.ok) return reply.code(upload.status).send({ error: upload.error });
    // Paused or not, the house campaign stays open for uploads: addPiece only refuses cancelled campaigns.
    const result = await addPiece(db, storage, house, upload, {
      status: 'approved', actorUserId: req.user!.id, displaySeconds: query.displaySeconds,
    });
    if (typeof result !== 'string' && result.mediaType === 'video') tvOptimizer?.enqueue(result.id);
    return sendPieceResult(reply, result);
  });

  const STEPS = {
    pause: { from: ['approved'], to: 'paused' },
    resume: { from: ['paused'], to: 'approved' },
    remove: { from: ['approved', 'paused'], to: 'removed' },
  } as const;
  for (const [step, { from, to }] of Object.entries(STEPS)) {
    app.post(`/api/partner/house/media/:id/${step}`, async (req, reply) => {
      const params = parse(MediaParams, req.params, reply);
      if (!params) return reply;
      const house = await find(req.user!.partnerId!);
      if (!house) return reply.code(404).send({ error: 'not_found' });
      if (step === 'remove') {
        const piece = await changePiece(db, {
          campaignId: house.id, pieceId: params.id, from: [...from], to, action: 'piece_removed', actorUserId: req.user!.id,
        });
        if (!piece) return reply.code(404).send({ error: 'not_found' });
        return { piece };
      }
      const [piece] = await db
        .update(media)
        .set({ status: to })
        .where(and(eq(media.id, params.id), eq(media.campaignId, house.id), eq(media.status, from[0])))
        .returning(PIECE);
      if (!piece) return reply.code(404).send({ error: 'not_found' });
      return { piece };
    });
  }

  /** Moves a media one place up or down in the partner's order (used when the order is "in sequence"). */
  app.post('/api/partner/house/media/:id/move', async (req, reply) => {
    const params = parse(MediaParams, req.params, reply);
    const body = params && parse(Move, req.body, reply);
    if (!params || !body) return reply;
    const house = await find(req.user!.partnerId!);
    if (!house) return reply.code(404).send({ error: 'not_found' });
    const list = await db.transaction(async (tx) => {
      // Lock the house so two moves at once cannot interleave their renumbering.
      await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, house.id)).for('update');
      const rows = await tx
        .select({ id: media.id })
        .from(media)
        .where(and(eq(media.campaignId, house.id), ne(media.status, 'removed')))
        .orderBy(sql`${media.position} asc nulls last`, asc(media.createdAt), asc(media.id));
      const ids = rows.map((r) => r.id);
      const i = ids.indexOf(params.id);
      if (i < 0) return null;
      const j = body.direction === 'up' ? i - 1 : i + 1;
      if (j >= 0 && j < ids.length) [ids[i], ids[j]] = [ids[j]!, ids[i]!];
      for (const [position, id] of ids.entries()) await tx.update(media).set({ position }).where(eq(media.id, id));
      return ids;
    });
    if (!list) return reply.code(404).send({ error: 'not_found' });
    return { media: await listMedia(house.id) };
  });
};
