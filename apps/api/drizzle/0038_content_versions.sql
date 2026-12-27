ALTER TABLE "blog_posts" ADD COLUMN "content_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "website_pages" ADD COLUMN "content_version" integer DEFAULT 1 NOT NULL;