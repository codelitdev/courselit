CREATE TABLE "checkout_offers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"source_plan_id" uuid NOT NULL,
	"add_on_product_id" uuid NOT NULL,
	"special_amount_minor" integer,
	"headline" text,
	"description" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "checkout_offers_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "checkout_offers_source_plan_id_unique" UNIQUE("source_plan_id"),
	CONSTRAINT "checkout_offers_special_amount_check" CHECK ("checkout_offers"."special_amount_minor" IS NULL OR "checkout_offers"."special_amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "checkout_items" ADD COLUMN "offer_id" uuid;--> statement-breakpoint
ALTER TABLE "storefront_checkout_sessions" ADD COLUMN "order_bump_offer_id" uuid;--> statement-breakpoint
ALTER TABLE "storefront_checkout_sessions" ADD COLUMN "order_bump_shown_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkout_offers" ADD CONSTRAINT "checkout_offers_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_offers" ADD CONSTRAINT "checkout_offers_source_plan_id_storefront_plans_id_fk" FOREIGN KEY ("source_plan_id") REFERENCES "public"."storefront_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_offers" ADD CONSTRAINT "checkout_offers_add_on_product_id_products_id_fk" FOREIGN KEY ("add_on_product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_offer_id_checkout_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."checkout_offers"("id") ON DELETE set null ON UPDATE no action;