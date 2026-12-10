CREATE TABLE "community_post_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"space_id" uuid,
	"school_account_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"media_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gif_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"video_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"time_zone" text,
	"repeat" text DEFAULT 'none' NOT NULL,
	"failure_reason" text,
	"last_published_post_id" text,
	"last_published_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_post_drafts_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "community_post_drafts_status_check" CHECK ("community_post_drafts"."status" IN ('draft', 'scheduled')),
	CONSTRAINT "community_post_drafts_repeat_check" CHECK ("community_post_drafts"."repeat" IN ('none', 'weekly')),
	CONSTRAINT "community_post_drafts_schedule_check" CHECK (("community_post_drafts"."status" = 'scheduled') = ("community_post_drafts"."scheduled_at" IS NOT NULL AND "community_post_drafts"."time_zone" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "community_post_drafts" ADD CONSTRAINT "community_post_drafts_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_drafts" ADD CONSTRAINT "community_post_drafts_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_drafts" ADD CONSTRAINT "community_post_drafts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_drafts" ADD CONSTRAINT "community_post_drafts_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_post_drafts_school_idx" ON "community_post_drafts" USING btree ("school_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "community_post_drafts_due_idx" ON "community_post_drafts" USING btree ("status","scheduled_at");