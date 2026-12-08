CREATE TABLE "learner_push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "learner_push_subscriptions" ADD CONSTRAINT "learner_push_subscriptions_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_push_subscriptions" ADD CONSTRAINT "learner_push_subscriptions_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "learner_push_subscriptions_endpoint_uidx" ON "learner_push_subscriptions" USING btree ("school_id","endpoint");--> statement-breakpoint
CREATE INDEX "learner_push_subscriptions_account_idx" ON "learner_push_subscriptions" USING btree ("school_id","school_account_id");