import { z } from 'zod';

/**
 * External feed contract, version 1 (docs/superpowers/specs/2026-11-25-feed-externo-anunciante.md). An advertiser
 * publishes blocks in order; each block is a short sequence of pieces played in a single turn of the campaign.
 * Unknown fields are ignored, so the source can grow without breaking Kraken.
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
const OptionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const HttpUrl = z.url({ protocol: /^https?$/ }).max(2000);

const Card = z.object({
  template: z.enum(['offer', 'contact']),
  image: HttpUrl.nullish().transform((v) => v ?? null),
  title: Text(200),
  subtitle: OptionalText(300),
  lines: z.array(z.string().trim().max(200)).max(8).default([]).transform((l) => l.filter(Boolean)),
  price: z
    .object({ label: Text(80), value: Text(80), installments: OptionalText(120) })
    .nullish()
    .transform((v) => v ?? null),
  badge: OptionalText(60),
  qrUrl: HttpUrl.nullish().transform((v) => v ?? null),
  footer: OptionalText(120),
});

const Piece = z
  .object({
    id: Text(200),
    updatedAt: Text(64),
    type: z.enum(['image', 'video', 'card']),
    url: HttpUrl.optional(),
    seconds: z.number().int().min(1).max(3600).optional(),
    card: Card.optional(),
  })
  .refine((p) => (p.type === 'card' ? !!p.card : !!p.url), { message: 'card needs card; image and video need url' });

const Block = z.object({
  id: Text(200),
  updatedAt: Text(64),
  pieces: z.array(Piece).min(1).max(50),
});

export const Feed = z
  .object({
    version: z.literal(1),
    blocks: z.array(Block).max(200),
  })
  .refine((f) => new Set(f.blocks.flatMap((b) => b.pieces.map((p) => p.id))).size === f.blocks.reduce((n, b) => n + b.pieces.length, 0), {
    message: 'piece ids must be unique',
  });

export type Feed = z.infer<typeof Feed>;
export type FeedPiece = Feed['blocks'][number]['pieces'][number];
export type FeedCard = z.infer<typeof Card>;

export function parseFeed(data: unknown): { ok: true; feed: Feed } | { ok: false; error: string } {
  const r = Feed.safeParse(data);
  if (r.success) return { ok: true, feed: r.data };
  const issue = r.error.issues[0];
  return { ok: false, error: issue ? `${issue.path.join('.') || 'feed'}: ${issue.message}` : 'invalid feed' };
}
