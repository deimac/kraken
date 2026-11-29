import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const krakenPlans = pgTable(
  'kraken_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    priceCents: integer('price_cents'),
    active: boolean('active').notNull().default(true),
    // Partners on this plan can connect the brand's Instagram to publish their subscribers' Stories.
    instagramStories: boolean('instagram_stories').notNull().default(false),
    ...timestamps,
  },
  (t) => [check('kraken_plans_price_check', sql`${t.priceCents} is null or ${t.priceCents} >= 0`)],
);

export const partners = pgTable(
  'partners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    status: text('status', { enum: ['active', 'inactive'] }).notNull().default('active'),
    weightLow: integer('weight_low').notNull().default(1),
    weightMedium: integer('weight_medium').notNull().default(2),
    weightHigh: integer('weight_high').notNull().default(3),
    defaultImageSeconds: integer('default_image_seconds').notNull().default(10),
    showInstitutional: boolean('show_institutional').notNull().default(false),
    krakenPlanId: uuid('kraken_plan_id').references(() => krakenPlans.id, { onDelete: 'restrict' }),
    transition: text('transition', { enum: ['fade', 'slide', 'cut'] }).notNull().default('fade'),
    transitionMs: integer('transition_ms').notNull().default(600),
    tvLastSeenAt: timestamp('tv_last_seen_at', { withTimezone: true }), // last manifest fetch by the partner's TV
    tvCodeHash: text('tv_code_hash').unique(), // sha256 of the TV access code (sign in without user/password)
    tvCodeExpiresAt: timestamp('tv_code_expires_at', { withTimezone: true }),
    // Direct access: the TV signs in by opening /player/<slug>, no code. Convenient for tests; anyone with the address can join.
    playerOpen: boolean('player_open').notNull().default(false),
    // How often the TVs look for new ads (seconds). Short while testing, 5 minutes in normal operation.
    refreshSeconds: integer('refresh_seconds').notNull().default(300),
    // Each TV plays the ads in its own random order (same proportions); false: every TV follows the same order.
    shuffle: boolean('shuffle').notNull().default(true),
    // YouTube mode (proof of concept), turned on per TV (sessions.youtube): those TVs play the partner's playlists in
    // the official player and break for ads. The YouTube account on the TV (Premium or not) is the partner's; turning
    // a TV on requires accepting the terms.
    breakEveryVideos: integer('break_every_videos').notNull().default(3), // ad break after this many videos
    breakMaxItems: integer('break_max_items').notNull().default(2), // ads per break
    youtubeTermsAcceptedAt: timestamp('youtube_terms_accepted_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check('partners_break_every_check', sql`${t.breakEveryVideos} between 1 and 50`),
    check('partners_break_items_check', sql`${t.breakMaxItems} between 1 and 20`),
    check('partners_refresh_check', sql`${t.refreshSeconds} in (15, 30, 60, 300)`),
    check('partners_status_check', sql`${t.status} in ('active', 'inactive')`),
    check(
      'partners_weights_check',
      sql`${t.weightLow} > 0 and ${t.weightMedium} > 0 and ${t.weightHigh} > 0`,
    ),
    check('partners_image_seconds_check', sql`${t.defaultImageSeconds} between 1 and 3600`),
    check('partners_transition_check', sql`${t.transition} in ('fade', 'slide', 'cut')`),
    check('partners_transition_ms_check', sql`${t.transitionMs} between 0 and 3000`),
  ],
);

export const PERSON_TYPES = ['pf', 'pj'] as const;

export const advertisers = pgTable(
  'advertisers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    email: text('email'),
    phone: text('phone'),
    source: text('source', { enum: ['manual', 'self_signup'] }).notNull(),
    personType: text('person_type', { enum: PERSON_TYPES }).notNull().default('pj'),
    document: text('document'), // CPF (pf) or CNPJ (pj), digits only; null only for legacy rows
    legalName: text('legal_name'),
    whatsapp: text('whatsapp'),
    notes: text('notes'),
    zip: text('zip'),
    street: text('street'),
    number: text('number'),
    complement: text('complement'),
    district: text('district'),
    city: text('city'),
    state: text('state'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check('advertisers_source_check', sql`${t.source} in ('manual', 'self_signup')`),
    check('advertisers_person_type_check', sql`${t.personType} in ('pf', 'pj')`),
    index('advertisers_partner_idx').on(t.partnerId),
    uniqueIndex('advertisers_partner_document_uq').on(t.partnerId, t.document).where(sql`${t.document} is not null`),
  ],
);

export const ROLES = ['admin', 'partner_user', 'advertiser', 'player'] as const;
export type Role = (typeof ROLES)[number];

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ROLES }).notNull(),
    partnerId: uuid('partner_id').references(() => partners.id, { onDelete: 'restrict' }),
    advertiserId: uuid('advertiser_id').references(() => advertisers.id, { onDelete: 'restrict' }),
    ...timestamps,
  },
  (t) => [
    check('users_role_check', sql`${t.role} in ('admin', 'partner_user', 'advertiser', 'player')`),
    // admin has no partner; every other role belongs to exactly one partner.
    check('users_partner_scope_check', sql`(${t.role} = 'admin') = (${t.partnerId} is null)`),
    check('users_advertiser_scope_check', sql`(${t.role} = 'advertiser') = (${t.advertiserId} is not null)`),
    uniqueIndex('users_one_player_per_partner').on(t.partnerId).where(sql`${t.role} = 'player'`),
    index('users_partner_idx').on(t.partnerId),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256(token) hex
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // TV sessions only: one per TV browser. Last manifest fetch (at most once a minute), its browser, and a name the partner gives it.
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    userAgent: text('user_agent'),
    label: text('label'),
    // This TV plays the partner's YouTube playlists between ad breaks; the other TVs only play ads.
    youtube: boolean('youtube').notNull().default(false),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/** Password recovery links sent by e-mail: single use, short-lived. Only the token's hash is stored. */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: text('id').primaryKey(), // sha256(token) hex
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('password_resets_user_idx').on(t.userId)],
);

/** Problems the partner's TVs report while playing (videos that do not load, stalls…), latest ones per partner. */
export const tvEvents = pgTable(
  'tv_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    mediaId: uuid('media_id'),
    detail: text('detail'),
    userAgent: text('user_agent'),
    // The deploy the TV's player was loaded from: tells problems of an older player from those of the current one.
    playerVersion: text('player_version'),
    at: timestamp('at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('tv_events_partner_idx').on(t.partnerId, t.id)],
);

export const FREQUENCY_LEVELS = ['low', 'medium', 'high'] as const;
export type FrequencyLevel = (typeof FREQUENCY_LEVELS)[number];

export const plans = pgTable(
  'plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    // Selling points shown on the plan card ("Anúncios 24/7", "Mais de 1.000 alunos por dia"), in order.
    benefits: text('benefits').array().notNull().default(sql`'{}'::text[]`),
    frequencyLevel: text('frequency_level', { enum: FREQUENCY_LEVELS }).notNull(),
    active: boolean('active').notNull().default(true), // false = archived
    maxVideos: integer('max_videos').notNull().default(1),
    maxImages: integer('max_images').notNull().default(1),
    maxVideoSeconds: integer('max_video_seconds').notNull().default(30),
    priceCents: integer('price_cents').notNull().default(0),
    periodMonths: integer('period_months').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    check('plans_frequency_check', sql`${t.frequencyLevel} in ('low', 'medium', 'high')`),
    check('plans_limits_check', sql`${t.maxVideos} between 0 and 50 and ${t.maxImages} between 0 and 50 and ${t.maxVideos} + ${t.maxImages} > 0`),
    check('plans_video_seconds_check', sql`${t.maxVideoSeconds} between 5 and 300`),
    check('plans_price_check', sql`${t.priceCents} >= 0`),
    check('plans_period_check', sql`${t.periodMonths} in (1, 3, 6, 12)`),
    index('plans_partner_idx').on(t.partnerId),
  ],
);

// A commercial campaign is shown to people as a "subscription" (assinatura): advertiser + plan + period, with pieces.
export const CAMPAIGN_STATUSES = ['active', 'paused', 'cancelled'] as const;
// 'network': Kraken's own network content (e.g. an advertiser's external feed), run by the admin on the partners it chose;
// partners never see it in their panel.
export const CAMPAIGN_KINDS = ['commercial', 'institutional', 'house', 'network'] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];
export const MEDIA_ORDERS = ['sequence', 'random'] as const;
export type MediaOrder = (typeof MEDIA_ORDERS)[number];
export const PAYMENT_STATUSES = ['pending', 'paid'] as const;
// 'paused': the partner's own media taken off the TVs for now, without removing it.
export const PIECE_STATUSES = ['pending_review', 'approved', 'rejected', 'removed', 'paused'] as const;
export type PieceStatus = (typeof PIECE_STATUSES)[number];
export const REVIEW_ACTIONS = [
  'submitted', 'approved', 'changes_requested', 'cancelled', // legacy campaign flow
  'created', 'paused', 'resumed', 'payment', 'piece_added', 'piece_submitted', 'piece_approved', 'piece_rejected', 'piece_removed',
  'period_changed',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id').references(() => partners.id, { onDelete: 'restrict' }),
    advertiserId: uuid('advertiser_id').references(() => advertisers.id, { onDelete: 'restrict' }),
    planId: uuid('plan_id').references(() => plans.id, { onDelete: 'restrict' }),
    // 'house': the partner's own media, always on, one per partner (no advertiser, plan or payment).
    kind: text('kind', { enum: CAMPAIGN_KINDS }).notNull(),
    name: text('name').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    status: text('status', { enum: CAMPAIGN_STATUSES }).notNull().default('active'),
    frequencyLevel: text('frequency_level', { enum: FREQUENCY_LEVELS }).notNull(),
    priceCents: integer('price_cents').notNull().default(0), // copied from the plan when created
    paymentStatus: text('payment_status', { enum: PAYMENT_STATUSES }).notNull().default('pending'),
    // House media only: play them in the partner's order or shuffled each round.
    mediaOrder: text('media_order', { enum: MEDIA_ORDERS }).notNull().default('random'),
    ...timestamps,
  },
  (t) => [
    check('campaigns_kind_check', sql`${t.kind} in ('commercial', 'institutional', 'house', 'network')`),
    check('campaigns_media_order_check', sql`${t.mediaOrder} in ('sequence', 'random')`),
    check('campaigns_status_check', sql`${t.status} in ('active', 'paused', 'cancelled')`),
    check('campaigns_payment_check', sql`${t.paymentStatus} in ('pending', 'paid')`),
    check('campaigns_frequency_check', sql`${t.frequencyLevel} in ('low', 'medium', 'high')`),
    check('campaigns_period_check', sql`${t.endsAt} > ${t.startsAt}`),
    check(
      'campaigns_scope_check',
      sql`(${t.kind} = 'commercial' and ${t.partnerId} is not null and ${t.advertiserId} is not null and ${t.planId} is not null)
       or (${t.kind} in ('institutional', 'network') and ${t.partnerId} is null and ${t.advertiserId} is null and ${t.planId} is null)
       or (${t.kind} = 'house' and ${t.partnerId} is not null and ${t.advertiserId} is null and ${t.planId} is null)`,
    ),
    uniqueIndex('campaigns_one_house_per_partner').on(t.partnerId).where(sql`${t.kind} = 'house'`),
    index('campaigns_partner_status_idx').on(t.partnerId, t.status),
    index('campaigns_advertiser_idx').on(t.advertiserId),
  ],
);

export const MEDIA_TYPES = ['image', 'video', 'card'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** What the player needs to draw a card (see apps/player/src/cards). */
export type CardIcon = 'building' | 'bed' | 'location' | 'moon' | 'users' | 'star' | 'whatsapp' | 'instagram' | 'phone' | 'email' | 'calendar';
export interface CardIconText { icon: CardIcon | null; text: string }
export interface CardData {
  template: 'offer' | 'contact' | 'property' | 'slide';
  title: string;
  subtitle: string | null;
  lines: string[];
  price: { label: string; value: string; installments: string | null } | null;
  badge: string | null;
  qrUrl: string | null;
  footer: string | null;
  // Layout details; absent on cards synced before they existed.
  badges?: string[];
  corner?: string | null;
  heading?: { text: string | null; strong: string | null } | null;
  facts?: CardIconText[];
  meta?: CardIconText[];
  note?: string | null;
  contacts?: CardIconText[];
  qrLabel?: string | null;
}

export const media = pgTable(
  'media',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id').references(() => partners.id, { onDelete: 'restrict' }),
    campaignId: uuid('campaign_id').notNull().references((): AnyPgColumn => campaigns.id, { onDelete: 'restrict' }),
    // Null only for a card without a picture.
    storageKey: text('storage_key').unique(),
    // 'card': an HTML card the player draws from cardData (picture, if any, in storageKey).
    mediaType: text('media_type', { enum: MEDIA_TYPES }).notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    durationMs: integer('duration_ms'),
    sha256: text('sha256').notNull(),
    displaySeconds: integer('display_seconds'),
    status: text('status', { enum: PIECE_STATUSES }).notNull().default('approved'),
    reviewReason: text('review_reason'),
    uploadedBy: uuid('uploaded_by').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    originalName: text('original_name'),
    // TV-optimized copy (fragmented MP4, uniform codec) and first-frame poster; see media/tv-optimize.ts.
    tvKey: text('tv_key'),
    posterKey: text('poster_key'),
    tvError: text('tv_error'),
    // Order the partner set for its own media ("in sequence"); null = upload order.
    position: integer('position'),
    cardData: jsonb('card_data').$type<CardData>(),
    // Pieces synced from an external feed: the feed's id and version, and the block they play in (see feeds/).
    externalId: text('external_id'),
    externalUpdatedAt: text('external_updated_at'),
    // Pieces sharing a block play one after the other in a single turn of the campaign, ordered by position.
    blockKey: text('block_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('media_type_check', sql`${t.mediaType} in ('image', 'video', 'card')`),
    check('media_display_check', sql`(${t.mediaType} in ('image', 'card')) = (${t.displaySeconds} is not null)`),
    check('media_card_check', sql`(${t.mediaType} = 'card') = (${t.cardData} is not null)`),
    check('media_storage_check', sql`${t.mediaType} = 'card' or ${t.storageKey} is not null`),
    uniqueIndex('media_campaign_external_uq').on(t.campaignId, t.externalId).where(sql`${t.externalId} is not null`),
    check('media_status_check', sql`${t.status} in ('pending_review', 'approved', 'rejected', 'removed', 'paused')`),
    index('media_campaign_idx').on(t.campaignId),
  ],
);

export const campaignReviews = pgTable(
  'campaign_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id, { onDelete: 'cascade' }),
    action: text('action', { enum: REVIEW_ACTIONS }).notNull(),
    mediaId: uuid('media_id').references(() => media.id, { onDelete: 'set null' }),
    reason: text('reason'),
    actorUserId: uuid('actor_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'campaign_reviews_action_check',
      sql`${t.action} in ('submitted', 'approved', 'changes_requested', 'cancelled', 'created', 'paused', 'resumed', 'payment',
        'piece_added', 'piece_submitted', 'piece_approved', 'piece_rejected', 'piece_removed', 'period_changed')`,
    ),
    index('campaign_reviews_campaign_idx').on(t.campaignId),
  ],
);

export const plays = pgTable(
  'plays',
  {
    id: uuid('id').primaryKey(), // generated by the player (UUIDv7): makes resends idempotent
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id, { onDelete: 'restrict' }),
    partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'restrict' }),
    mediaId: uuid('media_id').notNull().references(() => media.id, { onDelete: 'restrict' }),
    mediaType: text('media_type', { enum: MEDIA_TYPES }).notNull(),
    playedAt: timestamp('played_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('plays_media_type_check', sql`${t.mediaType} in ('image', 'video', 'card')`),
    index('plays_campaign_played_idx').on(t.campaignId, t.playedAt),
    index('plays_partner_played_idx').on(t.partnerId, t.playedAt),
  ],
);

export const INSTAGRAM_STATUSES = ['connected', 'needs_reconnect'] as const;

/** The brand's Instagram account a partner connected (one per partner); the token is encrypted (instagram/crypto.ts). */
export const instagramConnections = pgTable(
  'instagram_connections',
  {
    partnerId: uuid('partner_id').primaryKey().references(() => partners.id, { onDelete: 'cascade' }),
    igUserId: text('ig_user_id').notNull().unique(), // user_id from /me: the professional account
    igAppUserId: text('ig_app_user_id').notNull(), // user_id from the code exchange: Meta's callbacks may send either
    username: text('username').notNull(),
    accountType: text('account_type').notNull(),
    tokenCiphertext: text('token_ciphertext').notNull(),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }).notNull(),
    tokenRefreshedAt: timestamp('token_refreshed_at', { withTimezone: true }).notNull(), // when the current token was issued
    status: text('status', { enum: INSTAGRAM_STATUSES }).notNull().default('connected'),
    lastError: text('last_error'), // what the partner must know, never technical details
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
    connectedByUserId: uuid('connected_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [check('instagram_connections_status_check', sql`${t.status} in ('connected', 'needs_reconnect')`)],
);

/** The partner's YouTube playlists, played in `position` order and looped (YouTube mode). */
export const partnerYoutubePlaylists = pgTable(
  'partner_youtube_playlists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
    playlistId: text('playlist_id').notNull(), // the `list=` of the YouTube address
    title: text('title').notNull().default(''),
    position: integer('position').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('partner_youtube_playlists_partner_playlist_uq').on(t.partnerId, t.playlistId)],
);

/** Partners whose TVs play a network campaign. */
export const campaignPartners = pgTable(
  'campaign_partners',
  {
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id, { onDelete: 'cascade' }),
    partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.partnerId] }), index('campaign_partners_partner_idx').on(t.partnerId)],
);

export const FEED_STATUSES = ['ok', 'error'] as const;

/** External feed a network campaign pulls its pieces from (feeds/sync.ts). The key is sent as x-feed-key. */
export const campaignFeeds = pgTable(
  'campaign_feeds',
  {
    campaignId: uuid('campaign_id').primaryKey().references(() => campaigns.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    // Read-only key to a public catalog; never returned by the API (only its last characters).
    feedKey: text('feed_key').notNull(),
    autoApprove: boolean('auto_approve').notNull().default(true),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastStatus: text('last_status', { enum: FEED_STATUSES }),
    lastError: text('last_error'),
    // Claimed by a sync run until then, so two runs (e.g. old and new container during a deploy) never overlap.
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [check('campaign_feeds_status_check', sql`${t.lastStatus} is null or ${t.lastStatus} in ('ok', 'error')`)],
);
