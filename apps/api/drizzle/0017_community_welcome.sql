ALTER TABLE "communities" ADD COLUMN "welcome_message" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "onboarding_checklist" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "welcome_email_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "welcome_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "learner_memberships" ADD COLUMN "onboarding_dismissed_at" timestamp with time zone;--> statement-breakpoint
-- Members who joined before the welcome flow existed are not new: they skip
-- the welcome message, the checklist and the welcome email.
UPDATE "learner_memberships" SET "welcome_email_sent_at" = now(), "welcome_seen_at" = now(), "onboarding_dismissed_at" = now() WHERE "entity_type" = 'community';