CREATE TABLE "space_unfollows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "space_unfollows" ADD CONSTRAINT "space_unfollows_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_unfollows" ADD CONSTRAINT "space_unfollows_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_unfollows" ADD CONSTRAINT "space_unfollows_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "space_unfollows_space_account_uidx" ON "space_unfollows" USING btree ("space_id","school_account_id");--> statement-breakpoint
CREATE INDEX "space_unfollows_account_idx" ON "space_unfollows" USING btree ("school_account_id","school_id","space_id");