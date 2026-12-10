CREATE TABLE "learner_trial_usages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"status" text NOT NULL,
	"storefront_checkout_id" uuid,
	"community_checkout_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learner_trial_usages_entity_type_check" CHECK ("learner_trial_usages"."entity_type" IN ('product', 'community')),
	CONSTRAINT "learner_trial_usages_status_check" CHECK ("learner_trial_usages"."status" IN ('reserved', 'used', 'released'))
);
--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN "trial_days" integer;--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_subscriptions" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_subscriptions" ADD COLUMN "trial_converted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_subscriptions" ADD COLUMN "trial_reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN "trial_days" integer;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storefront_plans" ADD COLUMN "trial_days" integer;--> statement-breakpoint
ALTER TABLE "storefront_plans" ADD COLUMN "trial_requires_payment_method" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "storefront_subscriptions" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storefront_subscriptions" ADD COLUMN "trial_converted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "storefront_subscriptions" ADD COLUMN "trial_reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "learner_trial_usages" ADD CONSTRAINT "learner_trial_usages_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_trial_usages" ADD CONSTRAINT "learner_trial_usages_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_trial_usages" ADD CONSTRAINT "learner_trial_usages_storefront_checkout_id_storefront_checkout_attempts_id_fk" FOREIGN KEY ("storefront_checkout_id") REFERENCES "public"."storefront_checkout_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_trial_usages" ADD CONSTRAINT "learner_trial_usages_community_checkout_id_community_checkout_attempts_id_fk" FOREIGN KEY ("community_checkout_id") REFERENCES "public"."community_checkout_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "learner_trial_usages_live_uidx" ON "learner_trial_usages" USING btree ("school_id","school_account_id","entity_type","entity_id") WHERE "learner_trial_usages"."status" <> 'released';--> statement-breakpoint
CREATE INDEX "community_subscriptions_unconverted_trial_idx" ON "community_subscriptions" USING btree ("trial_ends_at") WHERE "community_subscriptions"."trial_ends_at" IS NOT NULL AND "community_subscriptions"."trial_converted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "storefront_subscriptions_unconverted_trial_idx" ON "storefront_subscriptions" USING btree ("trial_ends_at") WHERE "storefront_subscriptions"."trial_ends_at" IS NOT NULL AND "storefront_subscriptions"."trial_converted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "storefront_plans" ADD CONSTRAINT "storefront_plans_trial_days_check" CHECK ("storefront_plans"."trial_days" IS NULL OR ("storefront_plans"."trial_days" BETWEEN 1 AND 90 AND "storefront_plans"."kind" = 'subscription'));