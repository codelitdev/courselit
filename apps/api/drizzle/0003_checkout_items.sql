CREATE TABLE "checkout_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"storefront_checkout_id" uuid,
	"community_checkout_id" uuid,
	"role" text NOT NULL,
	"entity_type" text NOT NULL,
	"product_id" uuid,
	"community_id" uuid,
	"plan_id" uuid NOT NULL,
	"membership_id" uuid,
	"currency" text NOT NULL,
	"list_amount_minor" integer NOT NULL,
	"amount_minor" integer NOT NULL,
	"discount_amount_minor" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "checkout_items_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "checkout_items_checkout_check" CHECK (("checkout_items"."storefront_checkout_id" IS NOT NULL) <> ("checkout_items"."community_checkout_id" IS NOT NULL)),
	CONSTRAINT "checkout_items_entity_check" CHECK (("checkout_items"."entity_type" = 'product' AND "checkout_items"."product_id" IS NOT NULL AND "checkout_items"."community_id" IS NULL) OR ("checkout_items"."entity_type" = 'community' AND "checkout_items"."community_id" IS NOT NULL AND "checkout_items"."product_id" IS NULL)),
	CONSTRAINT "checkout_items_role_check" CHECK ("checkout_items"."role" IN ('main', 'add_on')),
	CONSTRAINT "checkout_items_amount_check" CHECK ("checkout_items"."amount_minor" >= 0 AND "checkout_items"."list_amount_minor" >= 0 AND "checkout_items"."discount_amount_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_storefront_checkout_id_storefront_checkout_attempts_id_fk" FOREIGN KEY ("storefront_checkout_id") REFERENCES "public"."storefront_checkout_attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_community_checkout_id_community_checkout_attempts_id_fk" FOREIGN KEY ("community_checkout_id") REFERENCES "public"."community_checkout_attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_items" ADD CONSTRAINT "checkout_items_plan_id_storefront_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."storefront_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkout_items_storefront_role_uidx" ON "checkout_items" USING btree ("storefront_checkout_id","role") WHERE "checkout_items"."storefront_checkout_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "checkout_items_community_role_uidx" ON "checkout_items" USING btree ("community_checkout_id","role") WHERE "checkout_items"."community_checkout_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "checkout_items_product_idx" ON "checkout_items" USING btree ("product_id");--> statement-breakpoint
-- Every checkout before this migration sold one item. Give each its main
-- item, keyed by the attempt's own id so re-running inserts nothing new.
INSERT INTO "checkout_items" ("id", "public_id", "school_id", "storefront_checkout_id", "role", "entity_type", "product_id", "plan_id", "currency", "list_amount_minor", "amount_minor", "discount_amount_minor", "created_at")
SELECT a."id", 'cki_' || replace(a."id"::text, '-', ''), a."school_id", a."id", 'main', 'product', a."product_id", a."plan_id", a."currency", coalesce(a."subtotal_amount_minor", a."amount_minor"), coalesce(a."subtotal_amount_minor", a."amount_minor"), a."discount_amount_minor", a."created_at"
FROM "storefront_checkout_attempts" a
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "checkout_items" ("id", "public_id", "school_id", "community_checkout_id", "role", "entity_type", "community_id", "plan_id", "currency", "list_amount_minor", "amount_minor", "discount_amount_minor", "created_at")
SELECT a."id", 'cki_' || replace(a."id"::text, '-', ''), a."school_id", a."id", 'main', 'community', a."community_id", a."plan_id", a."currency", coalesce(a."subtotal_amount_minor", a."amount_minor"), coalesce(a."subtotal_amount_minor", a."amount_minor"), a."discount_amount_minor", a."created_at"
FROM "community_checkout_attempts" a
ON CONFLICT DO NOTHING;
