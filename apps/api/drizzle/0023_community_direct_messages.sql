CREATE TABLE "community_conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"first_account_id" uuid NOT NULL,
	"second_account_id" uuid NOT NULL,
	"first_read_at" timestamp with time zone,
	"second_read_at" timestamp with time zone,
	"first_notified_at" timestamp with time zone,
	"second_notified_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_conversations_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
CREATE TABLE "community_direct_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"school_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sender_account_id" uuid NOT NULL,
	"content" text NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_direct_messages_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
CREATE TABLE "community_member_blocks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"blocker_account_id" uuid NOT NULL,
	"blocked_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "direct_messages_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "direct_messages_policy" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_conversations" ADD CONSTRAINT "community_conversations_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_conversations" ADD CONSTRAINT "community_conversations_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_conversations" ADD CONSTRAINT "community_conversations_first_account_id_school_accounts_id_fk" FOREIGN KEY ("first_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_conversations" ADD CONSTRAINT "community_conversations_second_account_id_school_accounts_id_fk" FOREIGN KEY ("second_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_direct_messages" ADD CONSTRAINT "community_direct_messages_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_direct_messages" ADD CONSTRAINT "community_direct_messages_conversation_id_community_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."community_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_direct_messages" ADD CONSTRAINT "community_direct_messages_sender_account_id_school_accounts_id_fk" FOREIGN KEY ("sender_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_blocks" ADD CONSTRAINT "community_member_blocks_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_blocks" ADD CONSTRAINT "community_member_blocks_blocker_account_id_school_accounts_id_fk" FOREIGN KEY ("blocker_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_blocks" ADD CONSTRAINT "community_member_blocks_blocked_account_id_school_accounts_id_fk" FOREIGN KEY ("blocked_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "community_conversations_pair_uidx" ON "community_conversations" USING btree ("community_id","first_account_id","second_account_id");--> statement-breakpoint
CREATE INDEX "community_conversations_first_idx" ON "community_conversations" USING btree ("first_account_id","last_message_at");--> statement-breakpoint
CREATE INDEX "community_conversations_second_idx" ON "community_conversations" USING btree ("second_account_id","last_message_at");--> statement-breakpoint
CREATE INDEX "community_direct_messages_conversation_idx" ON "community_direct_messages" USING btree ("conversation_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_member_blocks_pair_uidx" ON "community_member_blocks" USING btree ("blocker_account_id","blocked_account_id");--> statement-breakpoint
CREATE INDEX "community_member_blocks_blocked_idx" ON "community_member_blocks" USING btree ("blocked_account_id");