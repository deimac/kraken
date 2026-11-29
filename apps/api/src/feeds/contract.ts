import { z } from 'zod';

/**
 * External feed contract, version 1 (docs/superpowers/specs/2026-11-25-feed-externo-anunciante.md). An advertiser
 * publishes blocks in order; each block is a short sequence of pieces played in a single turn of the campaign.
 * Unknown fields are ignored, so the source can grow without breaking Kraken.
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
const OptionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const HttpUrl = z.url({ protocol: /^https?$/ }).max(2000);

/** Icons the player knows; an unknown one is dropped, never an error. */
export const CARD_ICONS = ['building', 'bed', 'location', 'moon', 'users', 'star', 'whatsapp', 'instagram', 'phone', 'email', 'calendar'] as const;
const Icon = z
  .string()
  .nullish()
  .transform((v) => ((CARD_ICONS as readonly string[]).includes(v ?? '') ? (v as (typeof CARD_ICONS)[number]) : null));
const IconText = z.object({ icon: Icon, text: Text(160) });
const List = <T extends z.ZodTypeAny>(item: T, max: number) => z.array(item).max(max).default([]);

/**
 * offer: photo behind, info panel at the bottom left (a travel package). property: the same for a stay, with a
 * heading on top. slide: photo with a caption. contact: logo, contact rows and a QR Code.
 */
const Card = z.object({
  template: z.enum(['offer', 'contact', 'property', 'slide']),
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
  // Layout details (all optional): pills on the top left, a badge on the top right, a heading over the photo,
  // highlighted rows, a row of facts, a closing note, contact rows and the QR Code's caption.
  badges: z.array(z.string().trim().max(60)).max(6).default([]).transform((l) => l.filter(Boolean)),
  corner: OptionalText(80),
  heading: z
    .object({ text: OptionalText(80), strong: OptionalText(80) })
    .nullish()
    .transform((v) => (v && (v.text || v.strong) ? v : null)),
  facts: List(IconText, 4),
  meta: List(IconText, 6),
  note: OptionalText(160),
  contacts: List(IconText, 4),
  qrLabel: OptionalText(60),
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
