/**
 * Which table that is keyed by a learner (their school account, their
 * membership, their login or their email) is in the data export, and which is
 * left out and why. `learner-erasure.ts` removes or detaches the same data, so
 * a table that erasure touches must appear here: a test compares both against
 * the schema and the erasure code, and fails for a table in neither list.
 *
 * `section` names the export lists (or `profile`) that carry the table's data.
 */
export type LearnerDataCoverage =
  | { section: string | readonly string[] }
  | { excluded: string };

const STAFF_CONTENT =
  "School content. Its created_by column credits the staff user who wrote it; it is not data about a learner.";
const SECRET =
  "Holds secrets or one-time credentials (digests, tokens); never exported.";
const PLATFORM_LOGIN =
  "Platform sign-in state of a team member (OAuth grants and the like), not school learner data.";

export const LEARNER_DATA_COVERAGE: Readonly<Record<string, LearnerDataCoverage>> = {
  // Identity and profile
  school_accounts: { section: "profile" },
  user: { section: "profile" },
  account: { section: "loginMethods" },
  memberships: { section: "teamRole" },
  school_sessions: { section: "signInSessions" },
  school_sso_identities: { section: "ssoIdentities" },
  school_sso_events: { section: "ssoSignInEvents" },
  invitations: { section: "teamInvitations" },
  cookie_consent_log: { section: "cookieConsents" },

  // Access
  learner_memberships: { section: "memberships" },

  // Purchases
  storefront_checkout_attempts: { section: "orders" },
  storefront_checkout_sessions: { section: "checkoutSessions" },
  storefront_payments: { section: ["payments", "refunds"] },
  storefront_invoices: { section: "invoices" },
  storefront_subscriptions: { section: "subscriptions" },
  community_checkout_attempts: { section: "orders" },
  community_payments: { section: ["payments", "refunds"] },
  community_invoices: { section: "invoices" },
  community_subscriptions: { section: "subscriptions" },
  // A use of a discount code: the code and what it took off are on the order.
  coupon_redemptions: { section: "orders" },
  // That the learner has had their one free trial of a product or community.
  learner_trial_usages: { section: "freeTrials" },
  coupons: { excluded: STAFF_CONTENT },

  // Learning
  lesson_progress: { section: "lessonProgress" },
  scorm_runtime_states: { section: "scorm" },
  lesson_evaluations: { section: "quizResults" },
  certificates: { section: "certificates" },
  download_links: { section: "downloads" },
  section_drip_email_deliveries: { section: "dripEmails" },

  // Community
  community_posts: { section: "communityPosts" },
  community_comments: { section: "communityComments" },
  community_reactions: { section: "communityReactions" },
  // Which options the learner picked in polls; their own polls are on their posts.
  community_poll_votes: { section: "communityPollVotes" },
  community_reports: { section: "communityReports" },
  community_post_subscribers: { section: "communityPostSubscriptions" },
  community_saved_posts: { section: "savedPosts" },
  // The learner's points ledger and the challenges they joined (#993).
  community_point_events: { section: "communityPoints" },
  community_challenge_participants: { section: "communityChallenges" },
  community_challenges: { excluded: STAFF_CONTENT },
  community_mentions: { section: "communityMentions" },
  space_followers: { section: "spaceFollows" },
  space_unfollows: { section: "spaceUnfollows" },
  space_feed_visits: { section: "feedVisits" },
  community_member_profiles: { section: "communityProfiles" },
  // Direct messages: the learner's conversations, the messages they sent (not
  // the other person's), and whom they blocked. Erasure deletes the learner's
  // conversations with both sides' messages, since a 1:1 conversation can't be
  // kept without the learner in it.
  community_conversations: { section: "directMessageConversations" },
  community_direct_messages: { section: "directMessages" },
  community_member_blocks: { section: "memberBlocks" },
  // A learner's answers to events, and which reminder emails went out.
  event_rsvps: { section: "eventRsvps" },
  // Bans, suspensions, mutes and content removals the learner was subject to.
  community_moderation_actions: { section: "communityModeration" },
  community_email_bans: {
    excluded:
      "A one-way digest of a banned email, kept so a banned person can't rejoin the community with a new account. It can't be turned back into the address, and it stays after erasure until the school lifts the ban.",
  },

  // Notifications, uploads, mail, activity
  notifications: { section: "notifications" },
  learner_notification_preferences: { section: "notificationPreferences" },
  learner_notification_settings: { section: "notificationSettings" },
  learner_notification_digest_items: { section: "notificationDigest" },
  staff_notification_preferences: { section: "teamNotificationPreferences" },
  media: { section: "uploads" },
  blog_posts: { section: "blogPosts" },
  activities: { section: "activity" },
  integration_outbox_jobs: { section: "emails" },

  // Left out
  community_activity_days: {
    excluded:
      "The days the learner was active in the community, for the owner's active-member counts. Derived from posts, comments, reactions, feed visits and sign-ins, which are exported; deleted with the account.",
  },
  community_membership_changes: {
    excluded:
      "When a community membership started or ended, for the owner's join and churn counts. Derived from the membership, which is exported; detached from the learner when they are erased.",
  },
  media_references: {
    excluded:
      "Links an upload to the post or page that uses it. It holds ids only, and the upload and the post are exported.",
  },
  media_upload_reservations: {
    excluded:
      "A short-lived hold on upload quota (a byte count and an expiry). No file and no personal data.",
  },
  rate_limit_events: {
    excluded:
      "Throttling counters for sign-in codes and uploads, kept for days, and digests of the network addresses a learner signed in from, kept for 90 days. Keyed by email or account id, with no content.",
  },
  audit_events: {
    excluded:
      "The school's security log. It holds the opaque contact id and the id of the staff user, nothing readable about the learner.",
  },
  platform_audit_events: {
    excluded: "What platform staff did; not tied to a learner.",
  },
  api_keys: {
    excluded:
      "Credentials owned by the school; the creator column is attribution only. Never exported, because of the key digests.",
  },
  learner_push_subscriptions: {
    excluded:
      "A browser's push notification address and the keys notifications to it are encrypted with. Device credentials, never exported; removed with the account.",
  },
  school_auth_tickets: { excluded: SECRET },
  school_login_codes: { excluded: SECRET },
  session: { excluded: SECRET },
  verification: { excluded: SECRET },
  storefront_webhook_events: {
    excluded:
      "Raw copies of the payment provider's notifications, kept only to drop duplicate deliveries. They repeat what orders, payments, invoices and subscriptions already export and can hold provider internals.",
  },
  payment_notifications: {
    excluded:
      "Opaque payment ids that stop a receipt being sent twice. No personal data.",
  },
  school_sso_requests: {
    excluded:
      "State of an administrator's test sign-in to a single sign-on connection. Short-lived, with no learner data.",
  },
  sso_shadow_users: { excluded: PLATFORM_LOGIN },
  oauth_access_token: { excluded: PLATFORM_LOGIN },
  oauth_refresh_token: { excluded: PLATFORM_LOGIN },
  oauth_consent: { excluded: PLATFORM_LOGIN },
  oauth_client: { excluded: PLATFORM_LOGIN },
  selected_schools: { excluded: PLATFORM_LOGIN },
  school_trials: {
    excluded: "A school owner's trial record on the platform, not learner data.",
  },
  held_subdomains: {
    excluded:
      "The subdomain of a deleted school and the account id of its owner, who may take it again. Not learner data.",
  },
  platform_marketing_contacts: {
    excluded:
      "Whether a dashboard user wants CourseLit's own news. Learners are never asked, so not learner data.",
  },
  products: { excluded: STAFF_CONTENT },
  product_sections: { excluded: STAFF_CONTENT },
  communities: { excluded: STAFF_CONTENT },
  certificate_templates: { excluded: STAFF_CONTENT },
  storefront_plans: { excluded: STAFF_CONTENT },
  preview_grants: { excluded: SECRET },
  events: { excluded: STAFF_CONTENT },
  community_post_drafts: {
    excluded:
      "A team member's unpublished or scheduled community post: school content, not data about a learner. Once published it is a community post.",
  },
};
