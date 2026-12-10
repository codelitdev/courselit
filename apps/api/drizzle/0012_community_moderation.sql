CREATE TABLE "community_email_bans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"email_digest" text NOT NULL,
	"banned_until" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "community_moderation_actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"action" text NOT NULL,
	"reason" text,
	"expires_at" timestamp with time zone,
	"removed_posts" integer DEFAULT 0 NOT NULL,
	"removed_comments" integer DEFAULT 0 NOT NULL,
	"actor_user_id" text,
	"actor_school_account_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_moderation_actions_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
ALTER TABLE "learner_memberships" DROP CONSTRAINT "learner_memberships_status_check";--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "banned_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "status_before_ban" text;--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "muted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "muted_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_email_bans" ADD CONSTRAINT "community_email_bans_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_email_bans" ADD CONSTRAINT "community_email_bans_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_actions" ADD CONSTRAINT "community_moderation_actions_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_actions" ADD CONSTRAINT "community_moderation_actions_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_actions" ADD CONSTRAINT "community_moderation_actions_membership_id_learner_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."learner_memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_actions" ADD CONSTRAINT "community_moderation_actions_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_actions" ADD CONSTRAINT "community_moderation_actions_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_actions" ADD CONSTRAINT "community_moderation_actions_actor_school_account_id_school_accounts_id_fk" FOREIGN KEY ("actor_school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "community_email_bans_community_email_uidx" ON "community_email_bans" USING btree ("community_id","email_digest");--> statement-breakpoint
CREATE INDEX "community_moderation_actions_membership_idx" ON "community_moderation_actions" USING btree ("membership_id","created_at");--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD CONSTRAINT "learner_memberships_status_check" CHECK ("learner_memberships"."status" IN ('active', 'payment_failed', 'expired', 'pending', 'rejected', 'paused', 'banned'));