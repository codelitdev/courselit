CREATE TABLE "community_poll_votes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"option_id" text NOT NULL,
	"school_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "poll" jsonb;--> statement-breakpoint
ALTER TABLE "community_post_drafts" ADD COLUMN "poll" jsonb;--> statement-breakpoint
ALTER TABLE "community_poll_votes" ADD CONSTRAINT "community_poll_votes_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_votes" ADD CONSTRAINT "community_poll_votes_post_id_community_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."community_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_votes" ADD CONSTRAINT "community_poll_votes_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "community_poll_votes_account_uidx" ON "community_poll_votes" USING btree ("post_id","school_account_id","option_id");--> statement-breakpoint
CREATE INDEX "community_poll_votes_account_idx" ON "community_poll_votes" USING btree ("school_id","school_account_id");