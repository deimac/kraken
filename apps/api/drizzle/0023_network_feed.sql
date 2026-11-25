CREATE TABLE "campaign_feeds" (
	"campaign_id" uuid PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"feed_key" text NOT NULL,
	"auto_approve" boolean DEFAULT true NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_feeds_status_check" CHECK ("campaign_feeds"."last_status" is null or "campaign_feeds"."last_status" in ('ok', 'error'))
);
--> statement-breakpoint
CREATE TABLE "campaign_partners" (
	"campaign_id" uuid NOT NULL,
	"partner_id" uuid NOT NULL,
	CONSTRAINT "campaign_partners_campaign_id_partner_id_pk" PRIMARY KEY("campaign_id","partner_id")
);
--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_kind_check";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_scope_check";--> statement-breakpoint
ALTER TABLE "media" DROP CONSTRAINT "media_type_check";--> statement-breakpoint
ALTER TABLE "media" DROP CONSTRAINT "media_display_check";--> statement-breakpoint
ALTER TABLE "plays" DROP CONSTRAINT "plays_media_type_check";--> statement-breakpoint
ALTER TABLE "media" ALTER COLUMN "storage_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "card_data" jsonb;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "external_updated_at" text;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "block_key" text;--> statement-breakpoint
ALTER TABLE "campaign_feeds" ADD CONSTRAINT "campaign_feeds_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_partners" ADD CONSTRAINT "campaign_partners_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_partners" ADD CONSTRAINT "campaign_partners_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_partners_partner_idx" ON "campaign_partners" USING btree ("partner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "media_campaign_external_uq" ON "media" USING btree ("campaign_id","external_id") WHERE "media"."external_id" is not null;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_kind_check" CHECK ("campaigns"."kind" in ('commercial', 'institutional', 'house', 'network'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_scope_check" CHECK (("campaigns"."kind" = 'commercial' and "campaigns"."partner_id" is not null and "campaigns"."advertiser_id" is not null and "campaigns"."plan_id" is not null)
       or ("campaigns"."kind" in ('institutional', 'network') and "campaigns"."partner_id" is null and "campaigns"."advertiser_id" is null and "campaigns"."plan_id" is null)
       or ("campaigns"."kind" = 'house' and "campaigns"."partner_id" is not null and "campaigns"."advertiser_id" is null and "campaigns"."plan_id" is null));--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_card_check" CHECK (("media"."media_type" = 'card') = ("media"."card_data" is not null));--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_storage_check" CHECK ("media"."media_type" = 'card' or "media"."storage_key" is not null);--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_type_check" CHECK ("media"."media_type" in ('image', 'video', 'card'));--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_display_check" CHECK (("media"."media_type" in ('image', 'card')) = ("media"."display_seconds" is not null));--> statement-breakpoint
ALTER TABLE "plays" ADD CONSTRAINT "plays_media_type_check" CHECK ("plays"."media_type" in ('image', 'video', 'card'));