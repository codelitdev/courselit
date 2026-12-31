CREATE TABLE "platform_marketing_contacts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"subscribed" boolean NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	"sendlit_contact_id" text,
	"billing_status" text DEFAULT 'none' NOT NULL,
	"plan" text DEFAULT 'none' NOT NULL
);
