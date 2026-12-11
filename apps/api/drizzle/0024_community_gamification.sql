CREATE TABLE "community_challenge_participants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"challenge_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "community_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"goal" text NOT NULL,
	"goal_count" integer NOT NULL,
	"space_id" uuid,
	"bonus_points" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_challenges_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "community_challenges_goal_check" CHECK ("community_challenges"."goal" IN ('posts', 'comments'))
);
--> statement-breakpoint
CREATE TABLE "community_point_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"action" text NOT NULL,
	"source_id" uuid NOT NULL,
	"points" integer NOT NULL,
	"revokes_id" uuid,
	"day" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_point_events_action_check" CHECK ("community_point_events"."action" IN ('post', 'comment', 'reaction_received', 'poll_vote', 'event_rsvp', 'challenge_bonus'))
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "gamification_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "gamification_points" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "reaction_points_daily_cap" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "community_challenge_participants" ADD CONSTRAINT "community_challenge_participants_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_participants" ADD CONSTRAINT "community_challenge_participants_challenge_id_community_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."community_challenges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_participants" ADD CONSTRAINT "community_challenge_participants_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenges" ADD CONSTRAINT "community_challenges_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenges" ADD CONSTRAINT "community_challenges_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenges" ADD CONSTRAINT "community_challenges_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_events" ADD CONSTRAINT "community_point_events_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_events" ADD CONSTRAINT "community_point_events_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_events" ADD CONSTRAINT "community_point_events_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "community_challenge_participants_uidx" ON "community_challenge_participants" USING btree ("challenge_id","school_account_id");--> statement-breakpoint
CREATE INDEX "community_challenge_participants_account_idx" ON "community_challenge_participants" USING btree ("school_id","school_account_id");--> statement-breakpoint
CREATE INDEX "community_challenges_community_idx" ON "community_challenges" USING btree ("community_id","ends_at");--> statement-breakpoint
CREATE INDEX "community_point_events_leaderboard_idx" ON "community_point_events" USING btree ("community_id","day","school_account_id");--> statement-breakpoint
CREATE INDEX "community_point_events_account_source_idx" ON "community_point_events" USING btree ("school_account_id","action","source_id");--> statement-breakpoint
CREATE INDEX "community_point_events_source_idx" ON "community_point_events" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_point_events_revokes_uidx" ON "community_point_events" USING btree ("revokes_id") WHERE "community_point_events"."revokes_id" is not null;--> statement-breakpoint
CREATE INDEX "community_comments_account_created_idx" ON "community_comments" USING btree ("school_account_id","created_at");--> statement-breakpoint
CREATE INDEX "community_posts_account_created_idx" ON "community_posts" USING btree ("school_account_id","created_at");--> statement-breakpoint
CREATE INDEX "community_reactions_account_created_idx" ON "community_reactions" USING btree ("school_account_id","created_at");