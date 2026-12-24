ALTER TABLE "school_hosts" DROP CONSTRAINT "school_hosts_hostname_unique";--> statement-breakpoint
ALTER TABLE "school_sso_connections" ADD COLUMN "enforcement_held" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "school_hosts" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "school_hosts" ADD COLUMN "consecutive_check_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "school_hosts_verified_hostname_uidx" ON "school_hosts" USING btree ("hostname") WHERE "school_hosts"."verification_status" = 'verified';