-- Discount codes. QA got these tables and columns by hand before this
-- migration existed, so every statement can run on a database that already
-- has them.
CREATE TABLE IF NOT EXISTS "coupon_redemptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"coupon_id" uuid NOT NULL,
	"school_account_id" uuid,
	"entity_type" text NOT NULL,
	"checkout_public_id" text NOT NULL,
	"currency" text NOT NULL,
	"amount_minor" integer NOT NULL,
	"discount_amount_minor" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coupon_redemptions_checkout_public_id_unique" UNIQUE("checkout_public_id"),
	CONSTRAINT "coupon_redemptions_entity_type_check" CHECK ("coupon_redemptions"."entity_type" IN ('product', 'community'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "coupons" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"code" text NOT NULL,
	"discount_type" text NOT NULL,
	"percent_off" integer,
	"amount_off_minor" integer,
	"currency" text,
	"applies_to" text DEFAULT 'all' NOT NULL,
	"product_ids" text[] DEFAULT '{}' NOT NULL,
	"community_ids" text[] DEFAULT '{}' NOT NULL,
	"plan_ids" text[] DEFAULT '{}' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"max_redemptions" integer,
	"max_redemptions_per_customer" integer,
	"duration" text DEFAULT 'once' NOT NULL,
	"duration_payments" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coupons_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "coupons_discount_type_check" CHECK (("coupons"."discount_type" = 'percent' AND "coupons"."percent_off" BETWEEN 1 AND 100 AND "coupons"."amount_off_minor" IS NULL)
        OR ("coupons"."discount_type" = 'fixed' AND "coupons"."amount_off_minor" > 0 AND "coupons"."currency" IS NOT NULL AND "coupons"."percent_off" IS NULL)),
	CONSTRAINT "coupons_applies_to_check" CHECK ("coupons"."applies_to" IN ('all', 'selected')),
	CONSTRAINT "coupons_duration_check" CHECK (("coupons"."duration" IN ('once', 'forever') AND "coupons"."duration_payments" IS NULL)
        OR ("coupons"."duration" = 'repeating' AND "coupons"."duration_payments" >= 2)),
	CONSTRAINT "coupons_status_check" CHECK ("coupons"."status" IN ('active', 'disabled')),
	CONSTRAINT "coupons_limits_check" CHECK (("coupons"."max_redemptions" IS NULL OR "coupons"."max_redemptions" > 0)
        AND ("coupons"."max_redemptions_per_customer" IS NULL OR "coupons"."max_redemptions_per_customer" > 0)),
	CONSTRAINT "coupons_window_check" CHECK ("coupons"."starts_at" IS NULL OR "coupons"."ends_at" IS NULL OR "coupons"."ends_at" > "coupons"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN IF NOT EXISTS "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN IF NOT EXISTS "coupon_code" text;--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN IF NOT EXISTS "subtotal_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN IF NOT EXISTS "discount_amount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "community_checkout_attempts" ADD COLUMN IF NOT EXISTS "discounted_payments" integer;--> statement-breakpoint
ALTER TABLE "community_invoices" ADD COLUMN IF NOT EXISTS "coupon_code" text;--> statement-breakpoint
ALTER TABLE "community_invoices" ADD COLUMN IF NOT EXISTS "discount_amount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "community_payments" ADD COLUMN IF NOT EXISTS "coupon_code" text;--> statement-breakpoint
ALTER TABLE "community_payments" ADD COLUMN IF NOT EXISTS "discount_amount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN IF NOT EXISTS "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN IF NOT EXISTS "coupon_code" text;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN IF NOT EXISTS "subtotal_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN IF NOT EXISTS "discount_amount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "storefront_checkout_attempts" ADD COLUMN IF NOT EXISTS "discounted_payments" integer;--> statement-breakpoint
ALTER TABLE "storefront_checkout_sessions" ADD COLUMN IF NOT EXISTS "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "storefront_invoices" ADD COLUMN IF NOT EXISTS "coupon_code" text;--> statement-breakpoint
ALTER TABLE "storefront_invoices" ADD COLUMN IF NOT EXISTS "discount_amount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "storefront_payments" ADD COLUMN IF NOT EXISTS "coupon_code" text;--> statement-breakpoint
ALTER TABLE "storefront_payments" ADD COLUMN IF NOT EXISTS "discount_amount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "coupons" ADD CONSTRAINT "coupons_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "coupon_redemptions_coupon_idx" ON "coupon_redemptions" USING btree ("coupon_id","school_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "coupons_school_code_uidx" ON "coupons" USING btree ("school_id","code");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "community_checkout_attempts" ADD CONSTRAINT "community_checkout_attempts_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "storefront_checkout_attempts" ADD CONSTRAINT "storefront_checkout_attempts_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "storefront_checkout_sessions" ADD CONSTRAINT "storefront_checkout_sessions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;