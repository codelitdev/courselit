CREATE TABLE "learner_notification_digest_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"notification_id" text NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"href" text,
	"created_at" timestamp with time zone NOT NULL,
	"digest_id" uuid,
	"digested_at" timestamp with time zone,
	"included" boolean
);
--> statement-breakpoint
CREATE TABLE "learner_notification_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"email_delivery" text DEFAULT 'instant' NOT NULL,
	"last_digest_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "learner_notification_digest_items" ADD CONSTRAINT "learner_notification_digest_items_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_notification_digest_items" ADD CONSTRAINT "learner_notification_digest_items_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_notification_settings" ADD CONSTRAINT "learner_notification_settings_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_notification_settings" ADD CONSTRAINT "learner_notification_settings_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learner_notification_digest_items_pending_idx" ON "learner_notification_digest_items" USING btree ("school_id","school_account_id","digest_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_notification_settings_account_uidx" ON "learner_notification_settings" USING btree ("school_id","school_account_id");