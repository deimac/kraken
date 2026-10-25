ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_kind_check";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_scope_check";--> statement-breakpoint
ALTER TABLE "media" DROP CONSTRAINT "media_status_check";--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "media_order" text DEFAULT 'random' NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "position" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "campaigns_one_house_per_partner" ON "campaigns" USING btree ("partner_id") WHERE "campaigns"."kind" = 'house';--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_media_order_check" CHECK ("campaigns"."media_order" in ('sequence', 'random'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_kind_check" CHECK ("campaigns"."kind" in ('commercial', 'institutional', 'house'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_scope_check" CHECK (("campaigns"."kind" = 'commercial' and "campaigns"."partner_id" is not null and "campaigns"."advertiser_id" is not null and "campaigns"."plan_id" is not null)
       or ("campaigns"."kind" = 'institutional' and "campaigns"."partner_id" is null and "campaigns"."advertiser_id" is null and "campaigns"."plan_id" is null)
       or ("campaigns"."kind" = 'house' and "campaigns"."partner_id" is not null and "campaigns"."advertiser_id" is null and "campaigns"."plan_id" is null));--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_status_check" CHECK ("media"."status" in ('pending_review', 'approved', 'rejected', 'removed', 'paused'));