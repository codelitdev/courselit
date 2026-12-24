import { createPlatformError, type PlatformError } from "@codelitdev/platform";
import { type CourseLitPermission, contract } from "@courselit/api-contract";

export type Audience = "school" | "account" | "system" | "public" | "learner";

export type CredentialKind = "session" | "oauth" | "api_key";

export type TeamOperationPolicy = {
  audience: "school";
  requiredPermissions?: readonly CourseLitPermission[];
  /** At least one of these is needed too; the domain decides which applies. */
  anyPermissions?: readonly CourseLitPermission[];
  ownerOnly?: boolean;
  allowedCredentials: readonly CredentialKind[];
  /** Browser sessions must have signed in recently. Other credentials the
   * operation allows were approved for it on their own, so it skips them. */
  recentAuthentication?: boolean;
};

export type AccountOperationPolicy = {
  audience: "account";
  allowedCredentials: readonly ("session" | "oauth")[];
  recentAuthentication?: boolean;
};

export type SystemOperationPolicy = {
  audience: "system";
  allowedCallers: readonly ("worker" | "webhook")[];
};

export type PublicOperationPolicy = {
  audience: "public";
};

export type LearnerOperationPolicy = {
  audience: "learner";
};

export type OperationPolicy =
  | TeamOperationPolicy
  | AccountOperationPolicy
  | SystemOperationPolicy
  | PublicOperationPolicy
  | LearnerOperationPolicy;

function schoolOp(
  requiredPermissions: readonly CourseLitPermission[],
  allowedCredentials: readonly CredentialKind[] = ["session", "oauth", "api_key"],
): TeamOperationPolicy {
  return {
    audience: "school",
    requiredPermissions,
    allowedCredentials,
  };
}

function schoolOwnerOp(
  allowedCredentials: readonly CredentialKind[] = ["session"],
  recentAuthentication = false,
): TeamOperationPolicy {
  return {
    audience: "school",
    ownerOnly: true,
    allowedCredentials,
    recentAuthentication,
  };
}

function schoolSessionOp(
  requiredPermissions: readonly CourseLitPermission[],
  recentAuthentication = false,
): TeamOperationPolicy {
  return {
    audience: "school",
    requiredPermissions,
    allowedCredentials: ["session"],
    recentAuthentication,
  };
}

function accountOp(
  allowedCredentials: readonly ("session" | "oauth")[] = ["session", "oauth"],
  recentAuthentication = false,
): AccountOperationPolicy {
  return {
    audience: "account",
    allowedCredentials,
    recentAuthentication,
  };
}

function systemOp(
  allowedCallers: readonly ("worker" | "webhook")[] = ["webhook"],
): SystemOperationPolicy {
  return {
    audience: "system",
    allowedCallers,
  };
}

function publicOp(): PublicOperationPolicy {
  return { audience: "public" };
}

function learnerOp(): LearnerOperationPolicy {
  return { audience: "learner" };
}

export const OPERATION_POLICIES = {
  // Service health
  health: publicOp(),
  ready: publicOp(),

  // Account & tenant selection
  listSchools: accountOp(["session", "oauth"]),
  createSchool: accountOp(["session"]),
  selectSchool: accountOp(["session"]),
  checkSchoolSubdomain: accountOp(["session"]),
  listAiConnections: accountOp(["session"]),
  disconnectAiConnection: accountOp(["session"]),
  getEntitlement: accountOp(["session", "oauth"]),
  getBillingCatalog: accountOp(["session", "oauth"]),
  previewTeamInvitation: accountOp(["session"]),
  acceptTeamInvitation: accountOp(["session"]),
  rejectTeamInvitation: accountOp(["session"]),
  acceptInvitation: accountOp(["session"]),

  // Webhooks
  stripeWebhook: systemOp(["webhook"]),
  razorpayWebhook: systemOp(["webhook"]),

  // Team lifecycle (browser session only)
  listSchoolTeam: schoolSessionOp(["members:read"]),
  createSchoolTeamInvitation: schoolSessionOp(["members:invite"]),
  resendSchoolTeamInvitation: schoolSessionOp(["members:invite"]),
  revokeSchoolTeamInvitation: schoolSessionOp(["members:manage"]),
  updateSchoolTeamMember: schoolSessionOp(["members:manage"]),
  removeSchoolTeamMember: schoolSessionOp(["members:manage"]),
  leaveSchoolTeam: schoolSessionOp([]),
  transferSchoolOwnership: schoolOwnerOp(["session"], true),
  createInvitation: schoolSessionOp(["members:invite"]),
  revokeInvitation: schoolSessionOp(["members:manage"]),

  // School configuration
  getSchoolOverview: schoolOp(["analytics:read"]),
  updateSchool: schoolOp(["school:write"]),
  getSchoolCodeInjection: schoolOp(["school:read"]),
  getSchoolPlanFeatures: schoolOp(["school:read"]),
  listSchoolAuditEvents: schoolOp(["school:write"]),
  updateSchoolCodeInjection: schoolOp(["school:write"], ["session", "oauth"]),
  getCookieConsentSettings: schoolOp(["school:read"]),
  updateCookieConsentSettings: schoolOp(["school:write"], ["session", "oauth"]),
  // Payment gateway credentials and storefront script injection are never
  // reachable with a long-lived API key: a leaked key must not be able to
  // redirect payments or inject scripts into the learner-facing site.
  getSchoolPaymentSettings: schoolOp(["commerce:manage"], ["session", "oauth"]),
  updateSchoolPaymentSettings: {
    ...schoolOp(["commerce:manage"], ["session", "oauth"]),
    recentAuthentication: true,
  },
  listSchoolHosts: schoolOp(["school:read"]),
  createSchoolHost: schoolOp(["school:write"]),
  deleteSchoolHost: schoolOp(["school:write"]),
  verifySchoolHost: schoolOp(["school:write"]),

  // Learner sign-in methods. Turning a method off can't hand anyone's account
  // to someone else, and the policy falls back to email codes, so API keys and
  // MCP may change it.
  getSchoolLoginMethods: schoolOp(["school:read"]),
  updateSchoolLoginMethods: schoolOp(["school:write"]),

  // Learner single sign-on. Whoever controls a connection's IdP settings can
  // sign in as every learner linked to it, so writes are owner-only, a
  // signed-in admin session only (no API key or OAuth client) and need a
  // recent sign-in. Reads are open to every credential and never carry
  // secrets or test attributes.
  listSsoConnections: schoolOp(["school:read"]),
  getSsoConnection: schoolOp(["school:read"]),
  createSsoConnection: schoolOwnerOp(["session"], true),
  updateSsoConnection: schoolOwnerOp(["session"], true),
  deleteSsoConnection: schoolOwnerOp(["session"], true),
  addSsoDomain: schoolOwnerOp(["session"], true),
  verifySsoDomain: schoolOwnerOp(["session"], true),
  deleteSsoDomain: schoolOwnerOp(["session"], true),
  startSsoConnectionTest: schoolOwnerOp(["session"], true),
  // Readable by the admin who started the test, within 15 minutes of it.
  getSsoConnectionTestResult: schoolOwnerOp(["session"]),
  activateSsoConnection: schoolOwnerOp(["session"], true),
  disableSsoConnection: schoolOwnerOp(["session"], true),
  unlinkSsoIdentity: schoolOwnerOp(["session"], true),

  // Mailing (broadcasts, sequences, templates). Sending is kept off API keys:
  // a leaked key must not be able to send email to the school's contacts.
  getMailingSettings: schoolOp(["contacts:read"]),
  updateMailingSettings: schoolOp(["contacts:write"]),
  getNewsletterSignupSettings: schoolOp(["contacts:read"]),
  updateNewsletterSignupSettings: schoolOp(["contacts:write"]),
  getSchoolEmailDelivery: schoolOp(["contacts:read"]),
  listMailSequences: schoolOp(["contacts:read"]),
  createMailSequence: schoolOp(["contacts:write"]),
  getMailSequence: schoolOp(["contacts:read"]),
  updateMailSequence: schoolOp(["contacts:write"]),
  deleteMailSequence: schoolOp(["contacts:write"]),
  getMailSequenceStats: schoolOp(["contacts:read"]),
  listMailSequenceSubscribers: schoolOp(["contacts:read"]),
  startMailSequence: schoolOp(["contacts:write"], ["session", "oauth"]),
  pauseMailSequence: schoolOp(["contacts:write"]),
  createMailSequenceEmail: schoolOp(["contacts:write"]),
  updateMailSequenceEmail: schoolOp(["contacts:write"]),
  deleteMailSequenceEmail: schoolOp(["contacts:write"]),
  sendMailSequenceTestEmail: schoolOp(["contacts:write"], ["session", "oauth"]),
  listSystemMailTemplates: schoolOp(["contacts:read"]),
  listMailTemplates: schoolOp(["contacts:read"]),
  createMailTemplate: schoolOp(["contacts:write"]),
  getMailTemplate: schoolOp(["contacts:read"]),
  updateMailTemplate: schoolOp(["contacts:write"]),
  duplicateMailTemplate: schoolOp(["contacts:write"]),
  deleteMailTemplate: schoolOp(["contacts:write"]),

  // Products & curriculum
  listProducts: schoolOp(["products:read"]),
  createProduct: schoolOp(["products:write"]),
  getProduct: schoolOp(["products:read"]),
  updateProduct: schoolOp(["products:write"]),
  deleteProduct: schoolOp(["products:delete"]),
  getProductAnalytics: schoolOp(["analytics:read"]),
  listProductCustomers: schoolOp(["products:read"]),
  getProductCustomerProgress: schoolOp(["products:read"]),
  cancelProductCustomerSubscription: schoolOp(["products:write"]),
  removeProductCustomerAccess: schoolOp(["products:write"]),
  listSections: schoolOp(["products:read"]),
  createSection: schoolOp(["products:write"]),
  updateSection: schoolOp(["products:write"]),
  deleteSection: schoolOp(["products:write"]),
  reorderSections: schoolOp(["products:write"]),
  getLesson: schoolOp(["products:read"]),
  getLessonContentFormat: schoolOp(["products:read"]),
  createLesson: schoolOp(["products:write"]),
  updateLesson: schoolOp(["products:write"]),
  publishLessonContent: schoolOp(["products:write"]),
  discardLessonDraft: schoolOp(["products:write"]),
  deleteLesson: schoolOp(["products:write"]),
  reorderLessons: schoolOp(["products:write"]),
  processScormPackage: schoolOp(["products:write"]),
  listPlans: schoolOp(["products:read"]),
  createPlan: schoolOp(["products:write"]),
  updatePlan: schoolOp(["products:write"]),
  archivePlan: schoolOp(["products:write"]),
  setPlanOrderBump: schoolOp(["products:write"]),
  removePlanOrderBump: schoolOp(["products:write"]),
  setDefaultPlan: schoolOp(["products:write"]),

  // Discount codes
  listCoupons: schoolOp(["commerce:read"]),
  getCoupon: schoolOp(["commerce:read"]),
  createCoupon: schoolOp(["commerce:manage"]),
  updateCoupon: schoolOp(["commerce:manage"]),
  deleteCoupon: schoolOp(["commerce:manage"]),
  readPreviewProduct: schoolOp(["products:read"]),
  getPreviewLessonMedia: schoolOp(["products:read"]),
  getPreviewLessonMediaItem: schoolOp(["products:read"]),
  createPreviewGrant: schoolOp(["products:write"]),

  // Contacts admin
  listContacts: schoolOp(["contacts:read"]),
  getContact: schoolOp(["contacts:read"]),
  listContactConsent: schoolOp(["contacts:read"]),
  listContactCookieConsents: schoolOp(["contacts:read"]),
  createContact: schoolOp(["contacts:write"]),
  importContacts: schoolOp(["contacts:write"]),
  updateContact: schoolOp(["contacts:write"]),
  updateContactMarketing: schoolOp(["contacts:write"]),
  deleteContact: schoolOp(["contacts:delete"]),
  exportContactData: schoolOp(["contacts:export"]),
  filterPreviewContacts: schoolOp(["contacts:read"]),
  listContactSegments: schoolOp(["contacts:read"]),
  createContactSegment: schoolOp(["contacts:write"]),
  getContactSegment: schoolOp(["contacts:read"]),
  updateContactSegment: schoolOp(["contacts:write"]),
  deleteContactSegment: schoolOp(["contacts:write"]),
  getContactSegmentMembers: schoolOp(["contacts:read"]),
  listContactTags: schoolOp(["contacts:read"]),
  getContactTagReferences: schoolOp(["contacts:read"]),
  renameContactTag: schoolOp(["contacts:write"]),
  deleteContactTag: schoolOp(["contacts:write"]),
  grantLearnerMembership: schoolOp(["contacts:write"]),

  // Community admin
  listCommunities: schoolOp(["communities:read"]),
  createCommunity: schoolOp(["communities:write"]),
  getCommunity: schoolOp(["communities:read"]),
  updateCommunity: schoolOp(["communities:write"]),
  deleteCommunity: schoolOp(["communities:write"]),
  getCommunityDirectorySettings: schoolOp(["communities:read"]),
  updateCommunityDirectorySettings: schoolOp(["communities:write"]),
  getCommunityWelcomeSettings: schoolOp(["communities:read"]),
  getCommunityAnalytics: schoolOp(["analytics:read"]),
  updateCommunityWelcomeSettings: schoolOp(["communities:write"]),
  getCommunityGamificationSettings: schoolOp(["communities:read"]),
  updateCommunityGamificationSettings: schoolOp(["communities:write"]),
  getCommunityLeaderboard: schoolOp(["communities:read"]),
  listCommunityChallenges: schoolOp(["communities:read"]),
  createCommunityChallenge: schoolOp(["communities:write"]),
  updateCommunityChallenge: schoolOp(["communities:write"]),
  deleteCommunityChallenge: schoolOp(["communities:write"]),
  getCommunityMessagingSettings: schoolOp(["communities:read"]),
  updateCommunityMessagingSettings: schoolOp(["communities:write"]),
  listCommunityMembers: schoolOp(["communities:read"]),
  exportCommunityMembers: schoolOp(["communities:read"]),
  bulkUpdateCommunityMembers: schoolOp(["communities:moderate"]),
  inviteCommunityMember: schoolOp(["communities:write"]),
  updateCommunityMembership: schoolOp(["communities:moderate"]),
  banCommunityMember: schoolOp(["communities:moderate"]),
  unbanCommunityMember: schoolOp(["communities:moderate"]),
  muteCommunityMember: schoolOp(["communities:moderate"]),
  unmuteCommunityMember: schoolOp(["communities:moderate"]),
  removeCommunityMemberContent: schoolOp(["communities:moderate"]),
  listCommunityMemberModeration: schoolOp(["communities:moderate"]),
  listCommunityPosts: schoolOp(["communities:read"]),
  updateCommunityPost: schoolOp(["communities:write"]),
  deleteCommunityPost: schoolOp(["communities:moderate"]),
  listCommunityComments: schoolOp(["communities:read"]),
  createCommunityComment: schoolOp(["communities:write"]),
  updateCommunityComment: schoolOp(["communities:write"]),
  deleteCommunityComment: schoolOp(["communities:moderate"]),
  toggleCommunityReaction: schoolOp(["communities:write"]),
  toggleCommunityPostSubscription: schoolOp(["communities:write"]),
  listCommunityReports: schoolOp(["communities:moderate"]),
  createCommunityReport: schoolOp(["communities:moderate"]),
  // A report on a course discussion is resolved by those who manage products.
  updateCommunityReport: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  listProductDiscussionReports: schoolOp(["products:write"]),
  getSchoolCommunity: schoolOp(["communities:read"]),
  listCommunityPlans: schoolOp(["communities:read"]),
  createCommunityPlan: schoolOp(["communities:write"]),
  updateCommunityPlan: schoolOp(["communities:write"]),
  archiveCommunityPlan: schoolOp(["communities:write"]),
  setCommunityPlanOrderBump: schoolOp(["communities:write"]),
  removeCommunityPlanOrderBump: schoolOp(["communities:write"]),
  setDefaultCommunityPlan: schoolOp(["communities:write"]),
  // Events: a product event is managed by those who manage products, a
  // community event by those who manage the community, and a public event by
  // either. The domain checks the event's audience (events.ts).
  listEvents: { ...schoolOp([]), anyPermissions: ["products:read", "communities:read"] },
  getEvent: { ...schoolOp([]), anyPermissions: ["products:read", "communities:read"] },
  listEventRsvps: {
    ...schoolOp([]),
    anyPermissions: ["products:read", "communities:read"],
  },
  createEvent: { ...schoolOp([]), anyPermissions: ["products:write", "communities:write"] },
  updateEvent: { ...schoolOp([]), anyPermissions: ["products:write", "communities:write"] },
  publishEvent: { ...schoolOp([]), anyPermissions: ["products:write", "communities:write"] },
  cancelEvent: { ...schoolOp([]), anyPermissions: ["products:write", "communities:write"] },
  deleteEvent: { ...schoolOp([]), anyPermissions: ["products:write", "communities:write"] },
  listSpaces: schoolOp(["communities:read"]),
  createSpace: schoolOp(["communities:write"]),
  getSpace: schoolOp(["communities:read"]),
  updateSpace: schoolOp(["communities:write"]),
  orderSpaces: schoolOp(["communities:write"]),
  deleteSpace: schoolOp(["communities:write"]),
  // A community space takes communities:moderate; a course's discussion
  // space takes products:write. The domain decides which applies.
  createSpacePost: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  // Drafts and scheduled posts follow the same rule per space; the list shows
  // only drafts in spaces the caller may post in.
  listCommunityPostDrafts: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  createCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  getCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  updateCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  deleteCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  scheduleCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  unscheduleCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },
  publishCommunityPostDraft: {
    ...schoolOp([]),
    anyPermissions: ["communities:moderate", "products:write"],
  },

  // Storefront & Website admin
  getSalesPage: schoolOp(["storefront:read"]),
  listSchoolWebsitePages: schoolOp(["storefront:read"]),
  createSchoolWebsitePage: schoolOp(["storefront:write"]),
  getSchoolWebsitePage: schoolOp(["storefront:read"]),
  updateSchoolWebsitePage: schoolOp(["storefront:write"]),
  // Deleting takes the content off the live site, like publishing changes it.
  deleteSchoolWebsitePage: schoolOp(["storefront:publish"]),
  publishSchoolWebsitePage: schoolOp(["storefront:publish"]),
  discardSchoolWebsitePage: schoolOp(["storefront:write"]),
  listSchoolWebsiteBlogs: schoolOp(["storefront:read"]),
  createSchoolWebsiteBlog: schoolOp(["storefront:write"]),
  getSchoolWebsiteBlog: schoolOp(["storefront:read"]),
  updateSchoolWebsiteBlog: schoolOp(["storefront:write"]),
  deleteSchoolWebsiteBlog: schoolOp(["storefront:publish"]),
  publishSchoolWebsiteBlog: schoolOp(["storefront:publish"]),
  unpublishSchoolWebsiteBlog: schoolOp(["storefront:publish"]),
  discardSchoolWebsiteBlog: schoolOp(["storefront:write"]),
  getSchoolWebsiteBranding: schoolOp(["storefront:read"]),
  updateSchoolWebsiteBranding: schoolOp(["storefront:write"]),
  listSchoolWebsiteBrandingThemes: schoolOp(["storefront:read"]),
  createSchoolWebsiteBrandingTheme: schoolOp(["storefront:write"]),
  updateSchoolWebsiteBrandingTheme: schoolOp(["storefront:write"]),

  // Media admin
  listMedia: schoolOp(["media:read"]),
  getMedia: schoolOp(["media:read"]),
  updateMedia: schoolOp(["media:write"]),
  deleteMedia: schoolOp(["media:delete"]),
  authorizeMediaUpload: schoolOp(["media:write"]),
  finalizeMediaUpload: schoolOp(["media:write"]),
  listMediaReferences: schoolOp(["media:read"]),
  searchUnsplash: schoolOp(["media:read"]),

  // Certificates admin
  listCertificateTemplates: schoolOp(["certificates:read"]),
  createCertificateTemplate: schoolOp(["certificates:write"]),
  updateCertificateTemplate: schoolOp(["certificates:write"]),
  getProductCertificateTemplate: schoolOp(["certificates:read"]),
  upsertProductCertificateTemplate: schoolOp(["certificates:write"]),

  // Setup wizard and onboarding checklist: school owner, browser session only.
  // Starting the CourseLit plan checkout is a billing action, so also owner only.
  startSchoolBillingCheckout: schoolOwnerOp(["session"]),
  getSchoolBillingPlan: schoolOwnerOp(["session"]),
  getSchoolBillingUsage: schoolOwnerOp(["session"]),
  cancelSchoolBillingPlan: schoolOwnerOp(["session"]),
  resumeSchoolBillingPlan: schoolOwnerOp(["session"]),
  getSchoolOnboarding: schoolOwnerOp(["session"]),
  updateSchoolOnboarding: schoolOwnerOp(["session"]),

  // API key management: school owner, browser session only. A key can never
  // list, mint, or revoke keys. Creating one needs a recent sign-in, because
  // the key outlives the session that made it.
  listApiKeys: schoolOwnerOp(["session"]),
  createApiKey: schoolOwnerOp(["session"], true),
  revokeApiKey: schoolOwnerOp(["session"]),

  // Admin notifications
  // A team member's own preferences: school membership is the only requirement.
  listStaffNotificationPreferences: schoolSessionOp([]),
  updateStaffNotificationPreference: schoolSessionOp([]),
  // A team member's own notifications: every staff member receives them and
  // the list only returns the caller's own, so no permission is needed (#1167).
  // Any team member can ask CourseLit's team for help from the admin.
  getSupportChatSettings: schoolSessionOp([]),
  createSupportSession: schoolSessionOp([]),
  listAdminNotifications: schoolSessionOp([]),
  markAdminNotificationRead: schoolSessionOp([]),
  markAllAdminNotificationsRead: schoolSessionOp([]),

  // Public catalog & storefront
  resolvePublicHost: publicOp(),
  getCaptchaConfig: publicOp(),
  getPublicProduct: publicOp(),
  getPublicLessonMedia: publicOp(),
  getPublicLessonMediaItem: publicOp(),
  getPublicLoginMethods: publicOp(),
  signUpForLeadMagnet: publicOp(),
  createCheckoutSession: publicOp(),
  getCheckoutSession: publicOp(),
  applyCheckoutSessionCoupon: publicOp(),
  removeCheckoutSessionCoupon: publicOp(),
  setCheckoutSessionOrderBump: publicOp(),
  removeCheckoutSessionOrderBump: publicOp(),
  listPublicProducts: publicOp(),
  listPublicCommunities: publicOp(),
  getPublicCommunity: publicOp(),
  listPublicPlans: publicOp(),
  listPublicCommunityPlans: publicOp(),
  getPublicSiteSettings: publicOp(),
  getPublicSitePage: publicOp(),
  getPublicSiteSitemap: publicOp(),
  listPublicSiteBlogs: publicOp(),
  getPublicSiteBlog: publicOp(),
  listPublicEvents: publicOp(),
  getPublicEvent: publicOp(),
  getPublicEventCalendar: publicOp(),
  verifyCertificate: publicOp(),
  subscribeNewsletter: publicOp(),
  confirmNewsletterSubscription: publicOp(),
  unsubscribeNotificationEmails: publicOp(),
  resubscribeNotificationEmails: publicOp(),

  // Storefront application endpoints
  createLearnerMembership: learnerOp(),
  learnerRequestEmailCode: learnerOp(),
  learnerVerifyEmailCode: learnerOp(),
  learnerStartGoogleSignIn: learnerOp(),
  learnerStartSsoSignIn: learnerOp(),
  consumeSchoolAuthTicket: learnerOp(),
  learnerSignOut: learnerOp(),
  learnerMe: learnerOp(),
  getLearnerSiteCodeInjection: learnerOp(),
  recordLearnerCookieConsent: learnerOp(),
  linkLearnerCookieConsent: learnerOp(),
  learnerCheckout: learnerOp(),
  startLearnerCheckoutSession: learnerOp(),
  getLearnerCheckout: learnerOp(),
  listLearnerProducts: learnerOp(),
  cancelLearnerProductSubscription: learnerOp(),
  listLearnerProgress: learnerOp(),
  learnerCompleteLesson: learnerOp(),
  learnerCreateDownloadLink: learnerOp(),
  evaluateLearnerQuiz: learnerOp(),
  getLearnerQuizAttempt: learnerOp(),
  getLearnerScormRuntime: learnerOp(),
  updateLearnerScormRuntime: learnerOp(),
  listLearnerCertificates: learnerOp(),
  listLearnerPurchases: learnerOp(),
  updateLearnerProfile: learnerOp(),
  exportLearnerData: learnerOp(),
  requestLearnerAccountDeletion: learnerOp(),
  cancelLearnerAccountDeletionRequest: learnerOp(),
  authorizeLearnerAvatarMediaUpload: learnerOp(),
  finalizeLearnerAvatarMediaUpload: learnerOp(),
  listLearnerCommunities: learnerOp(),
  listLearnerFeed: learnerOp(),
  markLearnerFeedSeen: learnerOp(),
  searchLearnerFeed: learnerOp(),
  listLearnerSavedPosts: learnerOp(),
  saveLearnerCommunityPost: learnerOp(),
  unsaveLearnerCommunityPost: learnerOp(),
  listLearnerConversations: learnerOp(),
  getLearnerUnreadMessages: learnerOp(),
  startLearnerConversation: learnerOp(),
  getLearnerConversation: learnerOp(),
  listLearnerDirectMessages: learnerOp(),
  sendLearnerDirectMessage: learnerOp(),
  markLearnerConversationRead: learnerOp(),
  reportLearnerDirectMessage: learnerOp(),
  blockLearnerMember: learnerOp(),
  unblockLearnerMember: learnerOp(),
  getLearnerCommunity: learnerOp(),
  listLearnerCommunityMembers: learnerOp(),
  getLearnerCommunityMember: learnerOp(),
  moderateLearnerCommunityMember: learnerOp(),
  getLearnerCommunityProfile: learnerOp(),
  updateLearnerCommunityProfile: learnerOp(),
  getLearnerCommunityWelcome: learnerOp(),
  updateLearnerCommunityWelcome: learnerOp(),
  getLearnerCommunityGamification: learnerOp(),
  getLearnerCommunityLeaderboard: learnerOp(),
  joinLearnerCommunityChallenge: learnerOp(),
  leaveLearnerCommunityChallenge: learnerOp(),
  leaveLearnerCommunity: learnerOp(),
  listLearnerCommunityPlans: learnerOp(),
  startLearnerCommunityCheckout: learnerOp(),
  getLearnerCommunityCheckout: learnerOp(),
  getLearnerCommunityPost: learnerOp(),
  updateLearnerCommunityPost: learnerOp(),
  deleteLearnerCommunityPost: learnerOp(),
  listLearnerCommunityComments: learnerOp(),
  createLearnerCommunityComment: learnerOp(),
  updateLearnerCommunityComment: learnerOp(),
  deleteLearnerCommunityComment: learnerOp(),
  toggleLearnerCommunityReaction: learnerOp(),
  voteLearnerCommunityPoll: learnerOp(),
  toggleLearnerCommunityPostSubscription: learnerOp(),
  createLearnerCommunityReport: learnerOp(),
  listLearnerCommunityMedia: learnerOp(),
  searchLearnerGifs: learnerOp(),
  listLearnerMentionSuggestions: learnerOp(),
  authorizeLearnerCommunityMediaUpload: learnerOp(),
  finalizeLearnerCommunityMediaUpload: learnerOp(),
  listLearnerNotifications: learnerOp(),
  markLearnerNotificationRead: learnerOp(),
  markAllLearnerNotificationsRead: learnerOp(),
  listLearnerNotificationPreferences: learnerOp(),
  updateLearnerNotificationPreference: learnerOp(),
  getLearnerNotificationSettings: learnerOp(),
  updateLearnerNotificationSettings: learnerOp(),
  getLearnerPushConfig: learnerOp(),
  createLearnerPushSubscription: learnerOp(),
  removeLearnerPushSubscription: learnerOp(),
  listLearnerSpaces: learnerOp(),
  followLearnerSpace: learnerOp(),
  unfollowLearnerSpace: learnerOp(),
  createLearnerSpacePost: learnerOp(),
  getLearnerSpacePost: learnerOp(),
  listLearnerEvents: learnerOp(),
  getLearnerEvent: learnerOp(),
  setLearnerEventRsvp: learnerOp(),
  getLearnerEventCalendar: learnerOp(),
} as const satisfies Record<string, OperationPolicy>;

export type OperationId = keyof typeof OPERATION_POLICIES;

export function getOperationPolicy(operationId: string): OperationPolicy | null {
  return (OPERATION_POLICIES as Record<string, OperationPolicy>)[operationId] ?? null;
}

/** Whether a credential kind may call an operation under its policy. */
export function credentialAllowedByPolicy(
  policy: OperationPolicy,
  credentialKind: CredentialKind,
): boolean {
  switch (policy.audience) {
    case "school":
      return policy.allowedCredentials.includes(credentialKind);
    case "account":
      return (policy.allowedCredentials as readonly CredentialKind[]).includes(
        credentialKind,
      );
    // Public, learner, and system operations are served by their own
    // authentication paths. A school API key never acts on them.
    default:
      return credentialKind !== "api_key";
  }
}

/**
 * Whether a caller holding these permissions may run a school operation:
 * every required permission, and school ownership where the policy asks for
 * it. Operations of other audiences are not decided here.
 */
export function operationPermissionsAllow(
  operationId: string,
  caller: { permissions: ReadonlySet<string>; isOwner: boolean },
): boolean {
  const policy = getOperationPolicy(operationId);
  if (policy?.audience !== "school") return true;
  if (policy.ownerOnly && !caller.isOwner) return false;
  const any = policy.anyPermissions ?? [];
  return (
    (policy.requiredPermissions ?? []).every((permission) =>
      caller.permissions.has(permission),
    ) &&
    (any.length === 0 || any.some((permission) => caller.permissions.has(permission)))
  );
}

function credentialNotAllowed(): PlatformError {
  return createPlatformError("forbidden", {
    safeDetails: { reason: "credential_not_allowed" },
  });
}

/**
 * Runtime, fail-closed credential gate (FrontLit model). Runs before any
 * staff-authenticated handler:
 * - a contract operation without a registered policy is denied for everyone;
 * - a credential kind outside the policy's allowed list is denied;
 * - a route that is not a contract operation is denied to every credential,
 *   unless the caller names it an internal browser route (`internalRoute`),
 *   and even then never to an API key.
 * Permissions are enforced right after, by `operationPermissionsAllow`.
 */
export function authorizeOperationCredential(
  operationId: string | null,
  credentialKind: CredentialKind,
  options: { internalRoute?: boolean } = {},
): PlatformError | null {
  if (operationId === null) {
    return options.internalRoute && credentialKind !== "api_key"
      ? null
      : credentialNotAllowed();
  }
  const policy = getOperationPolicy(operationId);
  if (!policy) return credentialNotAllowed();
  return credentialAllowedByPolicy(policy, credentialKind)
    ? null
    : credentialNotAllowed();
}

type CompiledRoute = {
  operationId: string;
  method: string;
  segments: readonly string[];
  literalCount: number;
};

const compiledRoutes: readonly CompiledRoute[] = Object.entries(
  contract as unknown as Record<string, { method: string; path: string }>,
).map(([operationId, route]) => {
  const segments = route.path.split("/").filter(Boolean);
  return {
    operationId,
    method: route.method.toUpperCase(),
    segments,
    literalCount: segments.filter((segment) => !segment.startsWith(":")).length,
  };
});

/**
 * Maps an HTTP request to its contract operation id. Literal segments win
 * over parameters (`/v1/media/unsplash` before `/v1/media/:mediaId`).
 */
export function resolveOperationId(method: string, path: string): string | null {
  const pathname = path.split("?", 1)[0] ?? path;
  const segments = pathname.split("/").filter(Boolean);
  const upper = method.toUpperCase();
  let best: CompiledRoute | null = null;
  for (const route of compiledRoutes) {
    if (route.method !== upper || route.segments.length !== segments.length) continue;
    const matches = route.segments.every(
      (segment, index) => segment.startsWith(":") || segment === segments[index],
    );
    if (matches && (!best || route.literalCount > best.literalCount)) best = route;
  }
  return best?.operationId ?? null;
}
