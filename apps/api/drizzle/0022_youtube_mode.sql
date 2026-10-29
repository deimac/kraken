CREATE TABLE "partner_youtube_playlists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"partner_id" uuid NOT NULL,
	"playlist_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "youtube_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "break_every_videos" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "break_max_items" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "youtube_terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partner_youtube_playlists" ADD CONSTRAINT "partner_youtube_playlists_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_youtube_playlists_partner_playlist_uq" ON "partner_youtube_playlists" USING btree ("partner_id","playlist_id");--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_break_every_check" CHECK ("partners"."break_every_videos" between 1 and 50);--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_break_items_check" CHECK ("partners"."break_max_items" between 1 and 20);