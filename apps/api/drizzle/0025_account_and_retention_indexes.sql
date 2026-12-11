DROP INDEX "download_links_active_lookup_idx";--> statement-breakpoint
DROP INDEX "community_member_profiles_school_account_idx";--> statement-breakpoint
DROP INDEX "community_mentions_account_idx";--> statement-breakpoint
DROP INDEX "community_poll_votes_account_idx";--> statement-breakpoint
DROP INDEX "community_challenge_participants_account_idx";--> statement-breakpoint
DROP INDEX "cookie_consent_log_school_account_idx";--> statement-breakpoint
DROP INDEX "event_rsvps_account_idx";--> statement-breakpoint
DROP INDEX "learner_memberships_school_account_lookup_idx";--> statement-breakpoint
DROP INDEX "learner_notification_digest_items_pending_idx";--> statement-breakpoint
DROP INDEX "learner_push_subscriptions_account_idx";--> statement-breakpoint
DROP INDEX "notifications_feed_idx";--> statement-breakpoint
DROP INDEX "school_sessions_school_account_idx";--> statement-breakpoint
DROP INDEX "space_followers_account_idx";--> statement-breakpoint
CREATE INDEX "lesson_evaluations_account_idx" ON "lesson_evaluations" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "media_created_by_account_idx" ON "media" USING btree ("created_by_school_account_id");--> statement-breakpoint
CREATE INDEX "section_drip_email_deliveries_membership_idx" ON "section_drip_email_deliveries" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "community_direct_messages_sender_idx" ON "community_direct_messages" USING btree ("sender_account_id");--> statement-breakpoint
CREATE INDEX "community_mentions_post_idx" ON "community_mentions" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "community_mentions_comment_idx" ON "community_mentions" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "community_moderation_actions_account_idx" ON "community_moderation_actions" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "community_moderation_actions_actor_account_idx" ON "community_moderation_actions" USING btree ("actor_school_account_id");--> statement-breakpoint
CREATE INDEX "community_post_subscribers_account_idx" ON "community_post_subscribers" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "community_reactions_entity_idx" ON "community_reactions" USING btree ("entity_id");--> statement-breakpoint
CREATE INDEX "community_reports_account_idx" ON "community_reports" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "community_reports_content_idx" ON "community_reports" USING btree ("content_id");--> statement-breakpoint
CREATE INDEX "community_saved_posts_post_idx" ON "community_saved_posts" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "community_activity_days_account_idx" ON "community_activity_days" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "community_membership_changes_account_idx" ON "community_membership_changes" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "community_post_drafts_account_idx" ON "community_post_drafts" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "community_checkout_attempts_account_idx" ON "community_checkout_attempts" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_account_idx" ON "coupon_redemptions" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "integration_outbox_jobs_finished_idx" ON "integration_outbox_jobs" USING btree ("updated_at") WHERE status IN ('done', 'failed');--> statement-breakpoint
CREATE INDEX "learner_notification_digest_items_digested_idx" ON "learner_notification_digest_items" USING btree ("digested_at") WHERE digest_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "learner_notification_preferences_account_idx" ON "learner_notification_preferences" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "learner_notification_settings_account_idx" ON "learner_notification_settings" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("school_account_id","school_id") WHERE read_at IS NULL;--> statement-breakpoint
CREATE INDEX "notifications_created_at_idx" ON "notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "media_upload_reservations_account_idx" ON "media_upload_reservations" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "rate_limit_events_created_at_idx" ON "rate_limit_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "invitations_invited_by_account_idx" ON "invitations" USING btree ("invited_by_school_account_id");--> statement-breakpoint
CREATE INDEX "invitations_accepted_by_account_idx" ON "invitations" USING btree ("accepted_by_school_account_id");--> statement-breakpoint
CREATE INDEX "school_accounts_user_idx" ON "school_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "school_sessions_user_idx" ON "school_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "storefront_checkout_attempts_account_idx" ON "storefront_checkout_attempts" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "storefront_checkout_sessions_account_idx" ON "storefront_checkout_sessions" USING btree ("school_account_id");--> statement-breakpoint
CREATE INDEX "download_links_active_lookup_idx" ON "download_links" USING btree ("school_account_id","school_id","product_id","expires_at");--> statement-breakpoint
CREATE INDEX "community_member_profiles_school_account_idx" ON "community_member_profiles" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "community_mentions_account_idx" ON "community_mentions" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "community_poll_votes_account_idx" ON "community_poll_votes" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "community_challenge_participants_account_idx" ON "community_challenge_participants" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "cookie_consent_log_school_account_idx" ON "cookie_consent_log" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "event_rsvps_account_idx" ON "event_rsvps" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "learner_memberships_school_account_lookup_idx" ON "learner_memberships" USING btree ("school_account_id","school_id","status");--> statement-breakpoint
CREATE INDEX "learner_notification_digest_items_pending_idx" ON "learner_notification_digest_items" USING btree ("school_account_id","school_id","digest_id","created_at");--> statement-breakpoint
CREATE INDEX "learner_push_subscriptions_account_idx" ON "learner_push_subscriptions" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "notifications_feed_idx" ON "notifications" USING btree ("school_account_id","school_id","created_at","id");--> statement-breakpoint
CREATE INDEX "school_sessions_school_account_idx" ON "school_sessions" USING btree ("school_account_id","school_id");--> statement-breakpoint
CREATE INDEX "space_followers_account_idx" ON "space_followers" USING btree ("school_account_id","school_id","space_id");