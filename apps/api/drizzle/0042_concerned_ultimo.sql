ALTER TABLE "billing_plan_change_attempts" ADD COLUMN "discount_codes" text[];--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD COLUMN "recurring_amount_minor" integer;