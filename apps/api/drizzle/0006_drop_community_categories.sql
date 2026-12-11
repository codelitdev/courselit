-- Posts written before spaces only had a category: put each in the community space of the same name.
UPDATE "community_posts" AS "p" SET "space_id" = "s"."id" FROM "spaces" AS "s" WHERE "p"."space_id" IS NULL AND "s"."school_id" = "p"."school_id" AND lower(trim("s"."name")) = lower(trim("p"."category")) AND NOT EXISTS (SELECT 1 FROM "products" AS "pr" WHERE "pr"."discussion_space_id" = "s"."id");--> statement-breakpoint
ALTER TABLE "communities" DROP COLUMN "categories";--> statement-breakpoint
ALTER TABLE "community_posts" DROP COLUMN "category";
