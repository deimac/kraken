CREATE TABLE "instagram_connections" (
	"partner_id" uuid PRIMARY KEY NOT NULL,
	"ig_user_id" text NOT NULL,
	"ig_app_user_id" text NOT NULL,
	"username" text NOT NULL,
	"account_type" text NOT NULL,
	"token_ciphertext" text NOT NULL,
	"token_expires_at" timestamp with time zone NOT NULL,
	"token_refreshed_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"next_check_at" timestamp with time zone NOT NULL,
	"connected_by_user_id" uuid,
	"connected_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instagram_connections_ig_user_id_unique" UNIQUE("ig_user_id"),
	CONSTRAINT "instagram_connections_status_check" CHECK ("instagram_connections"."status" in ('connected', 'needs_reconnect'))
);
--> statement-breakpoint
ALTER TABLE "kraken_plans" ADD COLUMN "instagram_stories" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "instagram_connections" ADD CONSTRAINT "instagram_connections_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instagram_connections" ADD CONSTRAINT "instagram_connections_connected_by_user_id_users_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;