CREATE TABLE "held_subdomains" (
	"subdomain" text PRIMARY KEY NOT NULL,
	"owner_user_id" text,
	"held_until" timestamp with time zone NOT NULL
);
