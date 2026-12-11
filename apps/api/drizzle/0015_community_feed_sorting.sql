CREATE TABLE "space_feed_visits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"space_id" uuid,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "space_feed_visits_account_space_uidx" UNIQUE NULLS NOT DISTINCT("school_account_id","space_id")
);
--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "last_activity_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL;--> statement-breakpoint
UPDATE "community_posts" AS p SET "last_activity_at" = GREATEST(p."created_at", COALESCE((SELECT max(c."created_at") FROM "community_comments" AS c WHERE c."post_id" = p."id" AND c."deleted_at" IS NULL), p."created_at"));--> statement-breakpoint
ALTER TABLE "space_feed_visits" ADD CONSTRAINT "space_feed_visits_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_feed_visits" ADD CONSTRAINT "space_feed_visits_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_feed_visits" ADD CONSTRAINT "space_feed_visits_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_posts_space_activity_idx" ON "community_posts" USING btree ("space_id","pinned","last_activity_at","id");--> statement-breakpoint
CREATE INDEX "community_posts_space_created_idx" ON "community_posts" USING btree ("space_id","pinned","created_at","id");