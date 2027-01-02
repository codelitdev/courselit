import type { SendLitSequence } from "./sendlit-client.js";
import {
  type AuthenticationResult,
  captureAndMapException,
  createPlatformError,
  healthReport,
  type PlatformError,
  type PlatformRequestContext,
  readinessReport,
  readOrCreateRequestId,
  toPublicHttpError,
  uuidv7,
} from "@codelitdev/platform";
import { retryAfterHeaders } from "./rate-limit-retry.js";
import { startSupportSession } from "./support-chat.js";
import {
  activityRangeSchema,
  contract,
  normalizeCourseLitPermissions,
  applyCheckoutCouponBodySchema,
  createCouponBodySchema,
  updateCouponBodySchema,
  auditEventListQuerySchema,
  authorizeMediaUploadBodySchema,
  communityListQuerySchema,
  communityPostListQuerySchema,
  learnerFeedSearchQuerySchema,
  learnerFeedQuerySchema,
  learnerSavedPostsQuerySchema,
  markLearnerFeedSeenBodySchema,
  communityMembershipListQuerySchema,
  communityCommentListQuerySchema,
  communityDirectoryQuerySchema,
  updateCommunityDirectorySettingsBodySchema,
  updateCommunityWelcomeSettingsBodySchema,
  updateCommunityGamificationSettingsBodySchema,
  communityLeaderboardQuerySchema,
  createCommunityChallengeBodySchema,
  updateCommunityChallengeBodySchema,
  updateCommunityMessagingSettingsBodySchema,
  learnerConversationListQuerySchema,
  startLearnerConversationBodySchema,
  learnerDirectMessageListQuerySchema,
  sendLearnerDirectMessageBodySchema,
  reportLearnerDirectMessageBodySchema,
  updateLearnerCommunityWelcomeBodySchema,
  updateLearnerCommunityProfileBodySchema,
  communityReactionBodySchema,
  communityStatusQuerySchema,
  communitySubscriptionBodySchema,
  createCertificateTemplateBodySchema,
  createCheckoutSessionBodySchema,
  createCommunityCommentBodySchema,
  createCommunityPaymentPlanBodySchema,
  createCommunityReportBodySchema,
  createContactSegmentBodySchema,
  renameContactTagBodySchema,
  createLearnerCheckoutBodySchema,
  createLearnerCommunityCheckoutBodySchema,
  createLearnerDownloadLinkBodySchema,
  createLessonBodySchema,
  createPreviewGrantBodySchema,
  createProductBodySchema,
  createSchoolBodySchema,
  schoolSubdomainAvailabilityQuerySchema,
  startSchoolBillingCheckoutBodySchema,
  updateSchoolOnboardingBodySchema,
  createSchoolHostBodySchema,
  createSchoolWebsiteBlogBodySchema,
  createSchoolWebsitePageBodySchema,
  createSchoolWebsiteThemeBodySchema,
  createSectionBodySchema,
  createSpaceBodySchema,
  createSpacePostBodySchema,
  createStorefrontPlanBodySchema,
  deleteSpaceBodySchema,
  evaluateQuizBodySchema,
  filterPreviewBodySchema,
  finalizeMediaUploadBodySchema,
  consumeSchoolAuthTicketBodySchema,
  learnerAvatarMediaAuthorizationBodySchema,
  learnerEmailCodeBodySchema,
  learnerStartGoogleBodySchema,
  learnerStartSsoBodySchema,
  learnerVerifyEmailCodeBodySchema,
  learnerAvatarMediaFinalizeBodySchema,
  learnerCommunityMediaAuthorizationBodySchema,
  learnerCommunityMediaFinalizeBodySchema,
  learnerCommunityMediaListQuerySchema,
  learnerGifSearchQuerySchema,
  mentionSuggestionsQuerySchema,
  leaveCommunityBodySchema,
  lessonDraftActionBodySchema,
  listContactsQuerySchema,
  listProductsQuerySchema,
  mediaAccessPolicySchema,
  mediaCategorySchema,
  createSupportSessionBodySchema,
  updateMarketingPreferenceBodySchema,
  leadMagnetSignUpBodySchema,
  newsletterConfirmBodySchema,
  notificationEmailResubscribeBodySchema,
  newsletterSubscribeBodySchema,
  notificationListQuerySchema,
  notificationPreferenceTypeSchema,
  learnerPushSubscriptionBodySchema,
  removeLearnerPushSubscriptionBodySchema,
  orderSpacesBodySchema,
  processScormPackageBodySchema,
  productAnalyticsRangeSchema,
  communityAnalyticsQuerySchema,
  reorderLessonsBodySchema,
  reorderSectionsBodySchema,
  scormRuntimeUpdateBodySchema,
  searchUnsplashQuerySchema,
  startCheckoutSessionBodySchema,
  createLearnerMembershipBodySchema,
  updateCertificateTemplateBodySchema,
  updateCommunityBodySchema,
  updateCommunityCommentBodySchema,
  inviteCommunityMemberBodySchema,
  bulkUpdateCommunityMembersBodySchema,
  banCommunityMemberBodySchema,
  communityModerationReasonBodySchema,
  moderateLearnerCommunityMemberBodySchema,
  muteCommunityMemberBodySchema,
  communityMembersExportQuerySchema,
  updateCommunityMembershipBodySchema,
  updateCommunityPaymentPlanBodySchema,
  updateCommunityPostBodySchema,
  updateLearnerCommunityPostBodySchema,
  voteCommunityPollBodySchema,
  updateCommunityReportBodySchema,
  updateContactBodySchema,
  updateContactMarketingBodySchema,
  exportContactDataBodySchema,
  createContactBodySchema,
  importContactsBodySchema,
  updateContactSegmentBodySchema,
  createMailSequenceBodySchema,
  createMailSequenceEmailBodySchema,
  mailSequenceListQuerySchema,
  mailSequenceSubscribersQuerySchema,
  mailTemplateBodySchema,
  mailTemplateListQuerySchema,
  updateMailingSettingsBodySchema,
  updateNewsletterSignupSettingsBodySchema,
  updateMailSequenceBodySchema,
  updateMailSequenceEmailBodySchema,
  updateLearnerProfileBodySchema,
  updateLessonBodySchema,
  updateMediaBodySchema,
  updateLearnerNotificationSettingsBodySchema,
  updateNotificationPreferenceBodySchema,
  updateProductBodySchema,
  updateSchoolBodySchema,
  updateSchoolCodeInjectionBodySchema,
  updateCookieConsentSettingsBodySchema,
  recordCookieConsentBodySchema,
  linkCookieConsentBodySchema,
  updateSchoolPaymentSettingsBodySchema,
  updateSchoolWebsiteBlogBodySchema,
  updateSchoolWebsiteBrandingBodySchema,
  updateSchoolWebsitePageBodySchema,
  updateSchoolWebsiteThemeBodySchema,
  updateSectionBodySchema,
  updateSpaceBodySchema,
  updateStorefrontPlanBodySchema,
  setPlanOrderBumpBodySchema,
  upsertProductCertificateTemplateBodySchema,
  verifySchoolHostBodySchema,
  websiteDraftActionBodySchema,
  isCodeEmbed,
} from "@courselit/api-contract";
import { isSchoolCurrency } from "@courselit/api-contract/money";
import { resolveLearnerLocale } from "@courselit/learner-i18n/locales";
import { lessonContentFormat } from "@courselit/lesson-content";
import { and, eq, isNull } from "drizzle-orm";
import { getSchoolOverview } from "./activities.js";
import {
  apiKeyDisplayPrefix,
  createApiKeyRecord,
  isApiKeyExpired,
  listApiKeyRecords,
  MAX_API_KEY_LIFETIME_MS,
  revokeApiKey,
} from "./auth/api-keys.js";
import { authenticateHttpRequest } from "./auth/authenticate.js";
import {
  authorizeOperationCredential,
  type CredentialKind,
  getOperationPolicy,
  operationPermissionsAllow,
  resolveOperationId,
} from "./auth/operation-policy.js";
import { hasRecentAuthentication } from "./auth/recent-authentication.js";
import {
  createLesson,
  getLesson,
  createSection,
  deleteLesson,
  deleteSection,
  getProduct,
  listSections,
  reorderLessons,
  reorderSections,
  updateLesson,
  publishLessonContent,
  discardLessonDraft,
  updateSection,
} from "./catalog.js";
import {
  createCertificateTemplate,
  getProductCertificateTemplate,
  listCertificateTemplates,
  listLearnerCertificates,
  updateCertificateTemplate,
  upsertProductCertificateTemplate,
  verifyCertificate,
} from "./certificates.js";
import { hasCodeSnippets } from "./code-snippets.js";
import { checkoutReturnUrl } from "./checkout-return.js";
import {
  returnsSavedMediaLinks,
  withFreshMediaLinks,
  withMediaLinkClient,
} from "./media-links.js";
import {
  applyCheckoutSessionCoupon,
  createCheckoutSession,
  getCheckoutSession,
  getLearnerCheckout,
  receivePaymentWebhook,
  removeCheckoutSessionCoupon,
  removeCheckoutSessionOrderBump,
  setCheckoutSessionOrderBump,
  startCheckoutSession,
  startLearnerCheckout,
} from "./commerce.js";
import {
  createComment,
  createReport,
  deleteComment,
  deleteCommunity,
  deletePost,
  getCommunity,
  getPost,
  getPublicCommunity,
  inviteCommunityMember,
  bulkUpdateCommunityMembers,
  exportCommunityMembers,
  leaveCommunity,
  listLearnerCommunities,
  listComments,
  listMemberships,
  listPosts,
  listProductDiscussionReports,
  listReports,
  togglePostSubscription,
  voteInCommunityPoll,
  toggleReaction,
  updateComment,
  updateCommunity,
  updateMembership,
  updatePost,
  updateReport,
} from "./communities.js";
import {
  type CommunityModerationInput,
  listCommunityMemberModeration,
  moderateCommunityMembership,
  moderateLearnerCommunityMember,
} from "./community-moderation-actions.js";
import { liftExpiredCommunityBans } from "./community-moderation.js";
import {
  blockLearnerMember,
  canMessageMember,
  getCommunityMessagingSettings,
  getLearnerConversation,
  getLearnerUnreadMessages,
  listLearnerConversations,
  listLearnerDirectMessages,
  markLearnerConversationRead,
  reportLearnerDirectMessage,
  sendLearnerDirectMessage,
  startLearnerConversation,
  unblockLearnerMember,
  updateCommunityMessagingSettings,
} from "./community-direct-messages.js";
import {
  getLearnerCommunityCheckout,
  listLearnerCommunityPlans,
  startLearnerCommunityCheckout,
} from "./community-commerce.js";
import {
  archiveCommunityPlan,
  createCommunityPlan,
  listCommunityPlans,
  listPublicCommunityPlans,
  setDefaultCommunityPlan,
  updateCommunityPlan,
} from "./community-plans.js";
import { removePlanOrderBump, setPlanOrderBump } from "./checkout-offers.js";
import {
  createContactSegment,
  deleteContact,
  deleteContactSegment,
  deleteContactTag,
  getContactTagReferences,
  listContactTags,
  renameContactTag,
  filterPreviewContacts,
  getContact,
  listContactConsent,
  getContactSegment,
  getContactSegmentMembers,
  listContacts,
  listContactSegments,
  recordCheckoutMarketingConsent,
  subscribeNewsletter,
  updateContact,
  contactPageIsValid,
  contactTagsAreValid,
  updateContactMarketing,
  createContact,
  importContacts,
  updateContactSegment,
} from "./contacts.js";
import {
  getCookieConsentSettings,
  hasPublishedPrivacyPage,
  linkCookieConsents,
  listContactCookieConsents,
  loadCookieConsentState,
  publicCookieConsentFor,
  recordCookieConsent,
  updateCookieConsentSettings,
} from "./cookie-consent.js";
import { exportContactData, exportOwnLearnerData } from "./learner-data-export.js";
import {
  cancelLearnerAccountDeletionRequest,
  requestLearnerAccountDeletion,
} from "./learner-deletion-request.js";
import { publicCaptchaConfig, verifyCaptcha } from "./captcha.js";
import { platformGoogleAvailable } from "./sign-in-policy.js";
import * as schema from "./db/schema/index.js";
import {
  resubscribeNotificationEmails,
  unsubscribeNotificationEmails,
} from "./notification-unsubscribe.js";
import { API_VERSION } from "./version.js";
import type { DispatchDeps } from "./deps.js";
import { createLearnerDownloadLink } from "./downloads.js";
import { listLearnerPurchases } from "./learner-purchases.js";
import { schoolEmailSender } from "./school-emails.js";
import {
  createBlogPost,
  createWebsitePage,
  createWebsiteTheme,
  deleteBlogPost,
  deleteWebsitePage,
  discardBlogPostDraft,
  unpublishBlogPost,
  discardWebsitePageDraft,
  getBlogPost,
  getPublicWebsiteSettings,
  getPublishedBlogPost,
  getPublishedWebsitePage,
  getSalesPage,
  getWebsiteBranding,
  getWebsitePage,
  listBlogPosts,
  getPublicSitemap,
  listPublishedBlogPosts,
  listWebsitePages,
  listWebsiteThemes,
  publishBlogPost,
  publishWebsitePage,
  updateBlogPost,
  updateWebsiteBranding,
  updateWebsitePage,
  updateWebsiteTheme,
} from "./website.js";
import { processNextIntegrationJob } from "./integration-provisioning.js";
import {
  acceptInvitation,
  createInvitation,
  previewInvitation,
  rejectInvitation,
  resendInvitation,
  revokeInvitation,
} from "./invitations.js";
import { readLearnerProfile } from "./learner-profile.js";
import {
  getCommunityDirectorySettings,
  getCommunityMemberProfile,
  getLearnerCommunityProfile,
  listCommunityDirectory,
  updateCommunityDirectorySettings,
  updateLearnerCommunityProfile,
} from "./community-directory.js";
import {
  getCommunityWelcomeSettings,
  getLearnerCommunityWelcome,
  updateCommunityWelcomeSettings,
  updateLearnerCommunityWelcome,
} from "./community-welcome.js";
import {
  createCommunityChallenge,
  deleteCommunityChallenge,
  getCommunityGamificationSettings,
  getCommunityLeaderboard,
  getLearnerCommunityGamification,
  getLearnerCommunityLeaderboard,
  joinLearnerCommunityChallenge,
  leaveLearnerCommunityChallenge,
  listCommunityChallenges,
  updateCommunityChallenge,
  updateCommunityGamificationSettings,
} from "./community-gamification.js";
import { listMentionSuggestions } from "./community-mentions.js";
import {
  assertLearnerSchool,
  authenticateLearner,
  clearLearnerSessionCookieHeader,
  type LearnerSession,
  completeLesson,
  enrolLearnerThemselves,
  getLearnerLessonMedia,
  grantLearnerMembership,
  signUpForLeadMagnet,
  learnerMe,
  isSecureCookieUrl,
  learnerSessionCookieHeader,
  listLearnerProducts,
  listLearnerProgress,
  readLoginNonceCookie,
  signOutLearner,
  updateLearnerProfile,
} from "./learners.js";
import {
  consumeSchoolAuthTicket,
  requestLearnerEmailCode,
  startLearnerGoogleSignIn,
  verifyLearnerEmailCode,
} from "./learner-sign-in.js";
import { createCourseLitMcp } from "./mcp.js";
import {
  authorizeLearnerAvatarUpload,
  authorizeLearnerCommunityMediaUpload,
  authorizeMediaUpload,
  deleteMedia,
  finalizeLearnerAvatarUpload,
  finalizeLearnerCommunityMediaUpload,
  finalizeMediaUpload,
  getMedia,
  listLearnerCommunityMedia,
  listMedia,
  listMediaReferences,
  updateMedia,
} from "./media.js";
import {
  listAdminNotifications,
  listLearnerNotificationPreferences,
  listStaffNotificationPreferences,
  updateStaffNotificationPreference,
  listLearnerNotifications,
  markAdminNotificationRead,
  markAllAdminNotificationsRead,
  markAllLearnerNotificationsRead,
  markLearnerNotificationRead,
  updateLearnerNotificationPreference,
} from "./notifications.js";
import {
  getLearnerNotificationSettings,
  updateLearnerNotificationSettings,
} from "./notification-digest.js";
import {
  deleteLearnerPushSubscription,
  getLearnerPushConfig,
  saveLearnerPushSubscription,
} from "./learner-push.js";
import { createOpenApiDocument } from "./openapi.js";
import { COURSELIT_PERMISSIONS, type CourseLitPermission } from "./permissions.js";
import { createPreviewGrant, readPreviewProduct } from "./preview.js";
import { getProductAnalytics } from "./product-analytics.js";
import { getCommunityAnalytics } from "./community-analytics.js";
import {
  getProductCustomerProgress,
  listProductCustomers,
} from "./product-customers.js";
import {
  cancelLearnerProductSubscription,
  cancelProductCustomerSubscription,
  removeProductCustomerAccess,
} from "./product-subscriptions.js";
import {
  createProduct,
  deleteProduct,
  listProducts,
  listPublicProducts,
  updateProduct,
} from "./products.js";
import { evaluateQuizLesson, readLatestQuizAttempt } from "./quiz.js";
import {
  changeSchoolCancellation,
  accountTrialDays,
  readBillingSession,
  readPublicBillingCatalog,
  readSchoolPlan,
  startSchoolCheckout,
} from "./school-billing.js";
import { headerSchoolId, resolveSchoolContext } from "./school-context.js";
import { schoolStateAllows, schoolStateError } from "./school-state.js";
import { assertTriggeredMailAllowed } from "./mail-abuse-limits.js";
import {
  checkSchoolSubdomain,
  disconnectAiConnection,
  listAiConnections,
  readSchoolOnboarding,
  updateSchoolOnboarding,
} from "./onboarding.js";
import {
  getMarketingPreference,
  updateMarketingPreference,
} from "./platform-marketing.js";
import {
  createSchoolCustomHost,
  deleteSchoolCustomHost,
  listSchoolHosts,
  verifySchoolCustomHost,
} from "./school-hosts.js";
import {
  checkoutMarketingBoxOf,
  canCreateSchool,
  createSchool,
  getSchoolCodeInjection,
  getSchoolPaymentSettings,
  listSchoolsForUser,
  canonicalHostState,
  defaultStorefrontHost,
  verifiedCustomHostname,
  loadSchoolByPublicId,
  storefrontOriginForHost,
  resolveSchoolByHost,
  updateSchoolCodeInjection,
  updateSchool,
  updateSchoolPaymentSettings,
} from "./schools.js";
import { CLIENT_IP_HEADER } from "./auth/api-key-throttle.js";
import { MarketingConsentSource, personConsent } from "./marketing-consent.js";
import { legacySubdomainsAmong } from "./legacy-schools.js";
import { startLearnerSsoSignIn } from "./learner-sso-sign-in.js";
import { usableLearnerMethods } from "./login-methods.js";
import { handleSsoAdminRequest } from "./sso-admin-routes.js";
import { handleCommunityPostDraftRequest } from "./community-post-draft-routes.js";
import {
  handleAdminEventRequest,
  handleLearnerEventRequest,
  handlePublicEventRequest,
} from "./event-routes.js";
import {
  getScormRuntimeState,
  processScormPackage,
  updateScormRuntimeState,
} from "./scorm.js";
import {
  addSequenceEmail,
  createSequence,
  createTemplate,
  deleteSequence,
  deleteSequenceEmail,
  deleteTemplate,
  duplicateTemplate,
  getMailingSettings,
  getSequence,
  getSequenceStats,
  listSequenceSubscribers,
  getTemplate,
  listSequences,
  listSystemTemplates,
  listTemplates,
  pauseSequence,
  sendSequenceEmailTest,
  startSequence,
  updateMailingSettings,
  updateSequence,
  runningSequenceRefusal,
  updateSequenceEmail,
  updateTemplate,
} from "./sendlit-service.js";
import { readLegacyAudience } from "./contact-filters.js";
import {
  confirmNewsletterSubscription,
  getNewsletterSignupSettings,
  updateNewsletterSignupSettings,
} from "./newsletter-signup.js";
import {
  listLearnerSavedPosts,
  saveLearnerPost,
  unsaveLearnerPost,
} from "./community-saved-posts.js";
import {
  createLearnerSpacePost,
  createLearnerSpaceReport,
  createSpace,
  createSpacePost,
  deleteSpace,
  followSpace,
  getAdminSpace,
  getLearnerSpacePost,
  listAdminSpaces,
  listLearnerSpaceFeed,
  markLearnerFeedSeen,
  searchLearnerFeed,
  listLearnerSpaces,
  listSpaceReports,
  orderSpaces,
  unfollowSpace,
  updateSpace,
} from "./spaces.js";
import {
  archivePlan,
  createPlan,
  listPlans,
  listPublicPlans,
  setDefaultPlan,
  updatePlan,
} from "./storefront.js";
import { sendTeamInvitationEmail } from "./system-mail.js";
import {
  leaveSchoolTeam,
  listSchoolTeam,
  removeSchoolTeamMember,
  transferSchoolOwnership,
  updateSchoolTeamMember,
} from "./team.js";

import { reserveTestEmails } from "./test-email-limits.js";
import type { DispatchResponse, IncomingRequest } from "./types.js";
import { decryptIntegrationSecret } from "./utils/integration-secrets.js";
import { schoolHasFeature, schoolPlanFeatureList } from "./plan-features.js";
import { listAuditEvents, recordAuditEvent, sequenceAuditAction } from "./audit-log.js";
import { lessonBlockAvailability } from "./lesson-pages.js";
import { lessonType, scormPlanError } from "./scorm-plan.js";
import {
  learnerMayUploadCommunityMedia,
  maxUploadBytes,
  storageGate,
} from "./storage.js";
import { schoolUsage } from "./usage.js";
import { type InviteKind, inviteLimitError, recordInvite } from "./invite-limits.js";
import {
  identifySchoolGroup,
  onboardingTransitionEvents,
  ProductEvent,
  schoolSubject,
  trackProductEvent,
} from "./product-events.js";
import {
  AUDIT_LOG_FEATURE,
  REMOVE_BRANDING_FEATURE,
  schoolPlan,
} from "./school-plan.js";
import {
  courseLitBadgeUrl,
  isSchoolOwnerAccount,
  reportAbuseUrl,
  storefrontPlanFlags,
} from "./storefront-plan.js";
import { changesPublicSite } from "./storefront-cache.js";
import {
  createCoupon,
  deleteCoupon,
  getCoupon,
  listCoupons,
  updateCoupon,
} from "./coupons.js";

export type { DispatchDeps };

/** The caller's network address, as the HTTP edge resolved it. */
function clientIpFrom(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  const value = headers[CLIENT_IP_HEADER];
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

/**
 * Records the "email me about other courses" box a learner submitted at
 * checkout or when enrolling in a free product. The school decides how the
 * box shows: while it is hidden nothing is recorded; the consent source
 * says whether the learner kept a ticked box or ticked an empty one. A
 * failure is logged and never blocks the purchase or the enrolment.
 */
async function recordLearnerMarketingChoice(
  deps: DispatchDeps,
  learner: Pick<LearnerSession, "school" | "learner">,
  headers: IncomingRequest["headers"],
  choice: { marketingConsent?: boolean; consentWording?: string },
) {
  const box = checkoutMarketingBoxOf(learner.school.checkoutMarketingBox);
  if (box === "hidden") return;
  try {
    await recordCheckoutMarketingConsent(deps.db, {
      schoolId: learner.school.id,
      schoolAccountId: learner.learner.id,
      marketingConsent: choice.marketingConsent,
      consent: personConsent(
        box === "ticked"
          ? MarketingConsentSource.CHECKOUT_CUSTOMER
          : MarketingConsentSource.CHECKOUT,
        headers,
        choice.consentWording,
      ),
      clock: deps.clock,
    });
  } catch (consentErr) {
    console.error("[recordCheckoutMarketingConsent error]", consentErr);
    deps.observability?.captureException({
      error: consentErr,
      source: "checkout.marketing_consent",
    });
  }
}

/** Invite limits apply on courselit.app only (S6); OSS sends its own mail. */
async function inviteLimitCheck(
  deps: DispatchDeps,
  schoolId: string,
  kind: InviteKind | "resend",
) {
  if (deps.billingMode !== "cloud") return null;
  return inviteLimitError(
    deps.db,
    schoolId,
    { newInvitation: kind === "team" },
    deps.clock.now(),
  );
}

async function inviteSent(
  deps: DispatchDeps,
  context: { tenantId?: string | null; principalId: string },
  kind: InviteKind,
) {
  if (deps.billingMode !== "cloud" || !context.tenantId) return;
  await recordInvite(
    deps.db,
    { schoolId: context.tenantId, userId: context.principalId, kind },
    deps.clock,
  );
}

const storageDeps = (deps: DispatchDeps) => ({
  db: deps.db,
  billing: deps.billing.billing,
  mode: deps.billingMode,
  clock: deps.clock,
});

const marketingDeps = (deps: DispatchDeps) => ({
  db: deps.db,
  clock: deps.clock,
  billingMode: deps.billingMode,
  config: deps.sendLit,
  logger: deps.observability?.logger,
});

const scormDeps = (deps: DispatchDeps) => ({
  db: deps.db,
  billing: deps.billing.billing,
  now: deps.clock.now(),
});

const mcpKits = new WeakMap<DispatchDeps, ReturnType<typeof createCourseLitMcp>>();

export function mcpFor(deps: DispatchDeps) {
  const existing = mcpKits.get(deps);
  if (existing) return existing;
  const created = createCourseLitMcp(deps);
  mcpKits.set(deps, created);
  return created;
}

function requestHeaders(request: IncomingRequest) {
  return request.headers;
}

function decryptStoredProviderSecret(value: string | undefined, secret: string) {
  if (!value) return "";
  if (!value.startsWith("v1.")) return value;
  try {
    return decryptIntegrationSecret(value, secret);
  } catch {
    return "";
  }
}

/** The refusal of a currency code no school can sell in. */
function currencyNotSupported(): PlatformError {
  return createPlatformError("validation_failed", {
    safeDetails: { reason: "currency_not_supported" },
  });
}

function requestIdFrom(request: IncomingRequest, deps: DispatchDeps) {
  return readOrCreateRequestId(
    typeof request.headers["x-request-id"] === "string"
      ? request.headers["x-request-id"]
      : undefined,
    deps.clock,
  );
}

function emitSchoolTelemetry(
  deps: DispatchDeps,
  request: IncomingRequest,
  input: {
    requestId: string;
    schoolId: string;
    principalId?: string;
    /** A school's learner: counted under the school's subject, never as a PostHog person. */
    learner?: boolean;
  },
) {
  deps.observability?.captureEvent({
    event: "request.context",
    source: "http.dispatch",
    subjectId: input.learner ? schoolSubject(input.schoolId) : input.principalId,
    ...(input.learner ? { groups: { school: input.schoolId } } : {}),
    properties: {
      path: request.path.split("?")[0] ?? request.path,
      method: request.method,
      school_id: input.schoolId,
      request_id: input.requestId,
    },
  });
}

function errorResponse(
  error: ReturnType<typeof createPlatformError>,
): DispatchResponse {
  const mapped = toPublicHttpError(error);
  const headers = retryAfterHeaders(error);
  return headers
    ? { status: mapped.status, body: mapped.body, headers }
    : { status: mapped.status, body: mapped.body };
}

/**
 * Internal dispatch options, never derived from an HTTP request. MCP's generic
 * `api.*` tools pass the identity they already authenticated so the call runs
 * through the same credential policy, school pinning, and handler checks as
 * REST.
 */
export type DispatchOptions = {
  authenticated?: AuthenticationResult<string> & { kind: "authenticated" };
};

export async function dispatch(
  deps: DispatchDeps,
  request: IncomingRequest,
  options: DispatchOptions = {},
): Promise<DispatchResponse> {
  const staffSchool: { publicId?: string } = {};
  let response = await withMediaLinkClient(deps, () =>
    dispatchRequest(deps, request, options, staffSchool),
  );
  if (response.status < 300 && response.body && returnsSavedMediaLinks(request.path)) {
    response = {
      ...response,
      body: await withFreshMediaLinks(deps, response.body, staffSchool.publicId),
    };
  }
  // A successful staff write can change the school's public site: have the
  // storefront drop its cached copy. Sent after the response is decided and
  // never awaited, so it can't slow down or fail the change.
  if (
    staffSchool.publicId &&
    deps.storefrontCache &&
    changesPublicSite(request.method, response.status)
  ) {
    deps.storefrontCache.invalidateSchool(staffSchool.publicId);
  }
  return response;
}

/** Whether any text in a JSON body holds a NUL character. */
function hasNulCharacter(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\0");
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasNulCharacter);
  if (ArrayBuffer.isView(value)) return false;
  return Object.entries(value).some(
    ([key, item]) => key.includes("\0") || hasNulCharacter(item),
  );
}

async function dispatchRequest(
  deps: DispatchDeps,
  request: IncomingRequest,
  options: DispatchOptions,
  /** Filled in once the request is known to be a staff request for a school. */
  staffSchool: { publicId?: string },
): Promise<DispatchResponse> {
  try {
    const [pathPart, queryString] = request.path.split("?", 2);
    const path = pathPart ?? request.path;
    const query = new URLSearchParams(queryString ?? "");
    // Postgres can't store a NUL character in text, so no field accepts one.
    if (hasNulCharacter(request.body) || request.path.includes("%00")) {
      return errorResponse(
        createPlatformError("validation_failed", {
          safeDetails: { reason: "invalid_characters" },
        }),
      );
    }
    if (request.method === "GET" && path === "/health") {
      return {
        status: 200,
        body: { ...healthReport(deps.serviceName, deps.clock), version: API_VERSION },
      };
    }
    if (request.method === "GET" && path === "/ready") {
      const report = readinessReport([{ name: "database", ready: deps.databaseReady }]);
      return {
        status: report.status === "ready" ? 200 : 503,
        body: report,
      };
    }
    if (request.method === "GET" && path === "/openapi.json") {
      return {
        status: 200,
        body: createOpenApiDocument(deps.auth.publicApiUrl),
      };
    }
    // The only host -> school mapping. Every other route names its school
    // explicitly (path, learner session, or admin x-school-id); the request
    // Host / X-Forwarded-Host never selects a tenant.
    if (request.method === "GET" && path === "/v1/public/captcha") {
      return { status: 200, body: publicCaptchaConfig() };
    }
    if (request.method === "GET" && path === "/v1/public/dashboard-sign-in-methods") {
      return {
        status: 200,
        body: { methods: platformGoogleAvailable() ? ["email", "google"] : ["email"] },
      };
    }
    if (request.method === "GET" && path === "/v1/public/resolve-host") {
      const host = query.get("host") ?? "";
      const school = await resolveSchoolByHost(deps.db, host);
      return school
        ? {
            status: 200,
            body: {
              schoolId: school.publicId,
              subdomain: school.subdomain,
              name: school.name,
              // Pending checkout, imported or suspended: the storefront shows a
              // neutral "not available" page instead of the site (section 3).
              offline:
                school.status === "pending_checkout" ||
                school.status === "imported" ||
                school.status === "suspended",
              ...(await canonicalHostState(deps.db, school, host)),
            },
          }
        : errorResponse(createPlatformError("not_found"));
    }

    const paymentWebhookMatch = /^\/v1\/storefront\/webhooks\/(stripe|razorpay)$/.exec(
      path,
    );
    if (request.method === "POST" && paymentWebhookMatch) {
      if (!request.rawBody) {
        return errorResponse(
          createPlatformError("validation_failed", {
            safeDetails: { reason: "raw_webhook_body_required" },
          }),
        );
      }
      const webhook = await receivePaymentWebhook(
        deps.db,
        paymentWebhookMatch[1] as "stripe" | "razorpay",
        request.rawBody,
        Object.fromEntries(
          Object.entries(request.headers).map(([name, value]) => [
            name.toLowerCase(),
            Array.isArray(value) ? value[0] : value,
          ]),
        ),
        deps.clock,
        requestIdFrom(request, deps),
        deps.paymentProvider,
      );
      return webhook.ok
        ? {
            status: 200,
            body: {
              received: true,
              duplicate: webhook.duplicate,
              status: webhook.status,
            },
          }
        : errorResponse(webhook.error);
    }

    if (path === "/mcp") {
      const mcp = mcpFor(deps);
      const result = await mcp.handle({
        method: request.method,
        headers: request.headers,
        body: request.body,
      });
      return {
        status: result.status,
        body: result.body,
        headers:
          result.status === 401
            ? {
                ...result.headers,
                "WWW-Authenticate": `Bearer resource_metadata="${deps.auth.publicApiUrl}/.well-known/oauth-protected-resource/mcp"`,
              }
            : result.headers,
      };
    }

    const previewLessonMediaMatch =
      /^\/v1\/preview\/products\/([^/]+)\/lessons\/([^/]+)\/media(?:\/([^/]+))?$/.exec(
        path,
      );
    if (request.method === "GET" && previewLessonMediaMatch) {
      const rawToken =
        request.headers["x-preview-token"] ?? request.headers["X-Preview-Token"];
      const token = Array.isArray(rawToken) ? rawToken[0] : rawToken;
      if (!token) return errorResponse(createPlatformError("unauthenticated"));
      const previewProduct = await readPreviewProduct(
        deps.db,
        {
          token,
          productPublicId: decodeURIComponent(previewLessonMediaMatch[1]!),
          schoolPublicId: headerSchoolId(request.headers),
        },
        deps.clock,
      );
      if (!previewProduct.ok) return errorResponse(previewProduct.error);
      const school = await loadSchoolByPublicId(deps.db, previewProduct.value.schoolId);
      if (!school) return errorResponse(createPlatformError("not_found"));
      const result = await getLearnerLessonMedia(
        deps.db,
        deps.mediaLit,
        {
          schoolId: school.id,
          productPublicId: previewProduct.value.id,
          lessonPublicId: decodeURIComponent(previewLessonMediaMatch[2]!),
          mediaPublicId:
            previewLessonMediaMatch[3] === undefined
              ? undefined
              : decodeURIComponent(previewLessonMediaMatch[3]),
          viewer: { kind: "preview" },
        },
        deps.clock.now(),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const previewReadMatch = /^\/v1\/preview\/products\/([^/]+)$/.exec(path);
    if (request.method === "GET" && previewReadMatch) {
      const rawToken =
        request.headers["x-preview-token"] ?? request.headers["X-Preview-Token"];
      const token = Array.isArray(rawToken) ? rawToken[0] : rawToken;
      if (!token) return errorResponse(createPlatformError("unauthenticated"));
      const result = await readPreviewProduct(
        deps.db,
        {
          token,
          productPublicId: decodeURIComponent(previewReadMatch[1]!),
          schoolPublicId: headerSchoolId(request.headers),
        },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const secureLearnerCookies = isSecureCookieUrl(deps.auth.publicApiUrl);
    const learnerAuth = await authenticateLearner(
      deps.db,
      request.headers,
      deps.clock,
      secureLearnerCookies,
    );
    // Learner and public routes of a read-only or offline school are gated on
    // the school's state before any handler runs (school-state.ts). The school
    // is the one in the path, else the one the request names, else the
    // learner's own.
    {
      const publicSchoolId = /^\/v1\/public\/([^/]+)\//.exec(path)?.[1];
      const isLearnerRoute =
        path.startsWith("/v1/learner/") || path === "/v1/auth/tickets/consume";
      if (publicSchoolId || isLearnerRoute) {
        const schoolPublicId = publicSchoolId
          ? decodeURIComponent(publicSchoolId)
          : (headerSchoolId(request.headers) ??
            (learnerAuth.kind === "authenticated"
              ? learnerAuth.value.school.publicId
              : null));
        const stateSchool = schoolPublicId
          ? await loadSchoolByPublicId(deps.db, schoolPublicId)
          : null;
        if (
          stateSchool &&
          !schoolStateAllows({
            status: stateSchool.status,
            actor: isLearnerRoute ? "learner" : "public",
            method: request.method,
            operationId: resolveOperationId(request.method, path),
          })
        ) {
          return errorResponse(schoolStateError(stateSchool.status));
        }
      }
    }
    if (request.method === "POST" && path === "/v1/auth/tickets/consume") {
      const parsed = consumeSchoolAuthTicketBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const consumed = await consumeSchoolAuthTicket(
        deps.db,
        {
          ticket: parsed.data.ticket,
          nonce: readLoginNonceCookie(request.headers),
          schoolPublicId: headerSchoolId(request.headers),
        },
        deps.clock,
      );
      if (!consumed.ok) {
        return errorResponse(consumed.error);
      }
      return {
        status: 200,
        headers: {
          "Set-Cookie": learnerSessionCookieHeader(
            consumed.value.sessionToken,
            secureLearnerCookies,
          ),
        },
        body: consumed.value.dto,
      };
    }

    // Public school routes: `/v1/public/:schoolId/...`. The school is named in
    // the path by its public id; the request host is never consulted. A
    // learner session only enriches responses (enrolled view, membership,
    // own checkout) when it belongs to the same school as the path.
    const publicSchoolMatch = /^\/v1\/public\/([^/]+)(\/.+)$/.exec(path);
    if (publicSchoolMatch) {
      const school = await loadSchoolByPublicId(
        deps.db,
        decodeURIComponent(publicSchoolMatch[1]!),
      );
      if (!school) return errorResponse(createPlatformError("not_found"));
      const route = publicSchoolMatch[2]!;
      const publicSchool = {
        schoolId: school.id,
        publicId: school.publicId,
        currency: school.currency,
      };
      const learner =
        learnerAuth.kind === "authenticated" &&
        learnerAuth.value.school.id === school.id
          ? learnerAuth.value
          : null;
      const ok = (body: unknown, status = 200): DispatchResponse => ({ status, body });
      const respond = <T>(
        result:
          | { ok: true; value: T }
          | { ok: false; error: ReturnType<typeof createPlatformError> },
        map: (value: T) => unknown = (value) => value,
        status = 200,
      ): DispatchResponse =>
        result.ok ? ok(map(result.value), status) : errorResponse(result.error);
      const segment = (index: number) => decodeURIComponent(routeMatch![index]!);
      let routeMatch: RegExpExecArray | null = null;

      if (route === "/events" || route.startsWith("/events/")) {
        const eventResponse = await handlePublicEventRequest(deps, request, route, query, {
          schoolId: school.id,
          schoolAccountId: learner?.learner.id ?? null,
          authenticationMethod: learner?.authenticationMethod ?? null,
        });
        if (eventResponse) return eventResponse;
      }

      if (request.method === "GET") {
        if (route === "/site/settings") {
          const settings = await getPublicWebsiteSettings(
            deps.db,
            school.id,
            deps.clock,
          );
          const injection = await getSchoolCodeInjection(deps.db, school.id);
          const customHostname = await verifiedCustomHostname(deps.db, school.id);
          // Hidden products count: they are still sold through direct links,
          // and their buyers need a way to sign in from the header.
          const [[publishedProduct], [liveCommunity]] = await Promise.all([
            deps.db
              .select({ id: schema.products.id })
              .from(schema.products)
              .where(
                and(
                  eq(schema.products.schoolId, school.id),
                  eq(schema.products.status, "published"),
                ),
              )
              .limit(1),
            deps.db
              .select({ id: schema.communities.id })
              .from(schema.communities)
              .where(
                and(
                  eq(schema.communities.schoolId, school.id),
                  isNull(schema.communities.deletedAt),
                  eq(schema.communities.enabled, true),
                ),
              )
              .limit(1),
          ]);
          const flags = await storefrontPlanFlags(
            { db: deps.db, billing: deps.billing.billing, now: deps.clock.now() },
            school.id,
          );
          const codeSnippets = injection.ok ? injection.value.codeSnippets : [];
          const consentState = await loadCookieConsentState(deps.db, school.id);
          const privacyPublished = await hasPublishedPrivacyPage(deps.db, school.id);
          // During a trial the code is the owner's alone (S25): it never goes
          // out on this public, cacheable response.
          return ok({
            ...settings,
            codeSnippets: flags.publicCodeInjection ? codeSnippets : [],
            ownerOnlyCodeInjection:
              !flags.publicCodeInjection && hasCodeSnippets(codeSnippets),
            cookieConsent: consentState
              ? publicCookieConsentFor(consentState, {
                  codeVisible: flags.publicCodeInjection,
                  privacyPublished,
                })
              : {
                  enabled: true,
                  revision: 0,
                  categories: [],
                  title: null,
                  description: null,
                  policyUrl: null,
                },
            courseLitBadgeUrl: flags.showCourseLitBranding
              ? courseLitBadgeUrl(school.subdomain)
              : null,
            reportAbuseUrl: reportAbuseUrl(deps.billingMode),
            canonicalHost: customHostname,
            siteOrigin: storefrontOriginForHost(
              customHostname ?? defaultStorefrontHost(school.subdomain),
            ),
            hasPublishedOffers: Boolean(publishedProduct || liveCommunity),
            locale: resolveLearnerLocale(school.locale),
            hideFromSearch: school.hideFromSearch,
            blockAiTraining: school.blockAiTraining,
            checkoutMarketingBox: checkoutMarketingBoxOf(school.checkoutMarketingBox),
          });
        }
        if ((routeMatch = /^\/certificates\/([^/]+)$/.exec(route))) {
          const certificate = await verifyCertificate(deps.db, school.id, segment(1));
          return certificate
            ? ok(certificate)
            : errorResponse(createPlatformError("not_found"));
        }
        if (route === "/site/sitemap") {
          return ok(await getPublicSitemap(deps.db, school.id));
        }
        if (route === "/site/pages") {
          const slug = query.get("slug") ?? "";
          if (slug.length > 200) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const page = await getPublishedWebsitePage(
            deps.db,
            school.id,
            slug,
            deps.clock,
          );
          if (!page) return errorResponse(createPlatformError("not_found"));
          // Like the code snippets above: this response is public and cached for
          // everyone, so code the plan doesn't make public never goes in it. The
          // plan is only read for the few pages that hold such a block.
          if (!page.layout.some(isCodeEmbed)) return ok(page);
          const flags = await storefrontPlanFlags(
            { db: deps.db, billing: deps.billing.billing, now: deps.clock.now() },
            school.id,
          );
          return ok(
            flags.publicCodeInjection
              ? page
              : { ...page, layout: page.layout.filter((block) => !isCodeEmbed(block)) },
          );
        }
        if (route === "/site/blogs") {
          return ok(await listPublishedBlogPosts(deps.db, school.id));
        }
        if ((routeMatch = /^\/site\/blogs\/([^/]+)$/.exec(route))) {
          const slug = segment(1);
          if (slug.length === 0 || slug.length > 200) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const post = await getPublishedBlogPost(deps.db, school.id, slug);
          return post ? ok(post) : errorResponse(createPlatformError("not_found"));
        }
        if (route === "/products") {
          const parsed = listProductsQuerySchema.safeParse({
            cursor: query.get("cursor") ?? undefined,
            limit: query.get("limit") ?? undefined,
            kind: query.get("kind") ?? undefined,
          });
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await listPublicProducts(
            deps.db,
            publicSchool,
            parsed.data,
            deps.paymentProvider,
          );
          if (!result.ok) return errorResponse(result.error);
          return ok({ items: result.value, nextCursor: result.nextCursor });
        }
        if ((routeMatch = /^\/products\/([^/]+)$/.exec(route))) {
          const result = await getProduct(
            deps.db,
            { schoolId: school.id, publicId: school.publicId },
            segment(1),
            learner
              ? {
                  kind: "learner",
                  schoolAccountId: learner.schoolAccount.id,
                  learnerId: learner.schoolAccount.id,
                }
              : { kind: "public" },
            deps.clock.now(),
          );
          return respond(result);
        }
        if ((routeMatch = /^\/products\/([^/]+)\/plans$/.exec(route))) {
          return respond(
            await listPublicPlans(deps.db, publicSchool, segment(1), deps.paymentProvider),
            (items) => ({ items }),
          );
        }
        if (
          (routeMatch =
            /^\/products\/([^/]+)\/lessons\/([^/]+)\/media(?:\/([^/]+))?$/.exec(route))
        ) {
          const result = await getLearnerLessonMedia(
            deps.db,
            deps.mediaLit,
            {
              schoolId: school.id,
              productPublicId: segment(1),
              lessonPublicId: segment(2),
              mediaPublicId: routeMatch[3] === undefined ? undefined : segment(3),
              stored: routeMatch[3] === undefined && query.get("stored") === "true",
              viewer: learner
                ? {
                    kind: "learner",
                    schoolAccountId: learner.schoolAccount.id,
                    learnerId: learner.schoolAccount.id,
                  }
                : { kind: "public" },
            },
            deps.clock.now(),
          );
          return respond(result);
        }
        if (route === "/communities") {
          // The public community catalog is not offered; communities are
          // reached through their own pages.
          return errorResponse(createPlatformError("not_found"));
        }
        if ((routeMatch = /^\/communities\/([^/]+)$/.exec(route))) {
          const result = learner
            ? await getCommunity(deps.db, publicSchool, segment(1), {
                kind: "learner",
                schoolId: learner.school.id,
                schoolPublicId: learner.school.publicId,
                learnerId: learner.learner.id,
                learnerPublicId: learner.learner.publicId,
                authenticationMethod: learner.authenticationMethod,
              })
            : await getPublicCommunity(deps.db, publicSchool, segment(1));
          return respond(result);
        }
        if ((routeMatch = /^\/communities\/([^/]+)\/plans$/.exec(route))) {
          return respond(
            await listPublicCommunityPlans(
              deps.db,
              publicSchool,
              segment(1),
              deps.paymentProvider,
            ),
            (items) => ({ items }),
          );
        }
        if (route === "/login-methods") {
          // What the school's sign-in policy allows right now, including SSO
          // when the school has an active connection and the plan for it.
          const usable = await usableLearnerMethods(
            deps.db,
            deps.billing.billing,
            school,
          );
          return ok({
            schoolId: school.publicId,
            loginMethods: usable.methods,
            hasGoogle: usable.methods.includes("google"),
            hasSso: usable.methods.includes("sso"),
            ssoDisplayName: usable.ssoDisplayName,
          });
        }
        if ((routeMatch = /^\/checkout-sessions\/([^/]+)$/.exec(route))) {
          const result = await getCheckoutSession(
            deps.db,
            {
              schoolId: school.id,
              sessionPublicId: segment(1),
              learnerId: learner?.learner.id,
            },
            deps.clock,
            deps.paymentProvider,
          );
          return respond(result);
        }
      }

      if (request.method === "POST") {
        if (route === "/lead-magnets") {
          const parsed = leadMagnetSignUpBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const human = await verifyCaptcha(request.headers);
          if (!human.ok) return errorResponse(human.error);
          // Anyone can type anyone's address here (S14, S28).
          const leadIp = request.headers[CLIENT_IP_HEADER];
          const allowed = await assertTriggeredMailAllowed(
            deps.db,
            {
              schoolId: school.id,
              kind: "lead_magnet",
              email: parsed.data.email,
              clientIp: (Array.isArray(leadIp) ? leadIp[0] : leadIp) ?? null,
            },
            deps.clock,
          );
          if (!allowed.ok) return errorResponse(allowed.error);
          const result = await signUpForLeadMagnet(
            deps.db,
            {
              schoolId: school.id,
              publicSchoolId: school.publicId,
              productPublicId: parsed.data.productId,
              email: parsed.data.email,
              requestId: requestIdFrom(request, deps),
              consent: personConsent(
                MarketingConsentSource.LEAD_MAGNET,
                request.headers,
                parsed.data.consentWording,
              ),
            },
            deps.clock,
          );
          return respond(result, (value) => ({
            status: "sent" as const,
            email: value.email,
          }));
        }
        if (route === "/newsletter/subscribe") {
          const parsed = newsletterSubscribeBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const human = await verifyCaptcha(request.headers);
          if (!human.ok) return errorResponse(human.error);
          const result = await subscribeNewsletter(deps.db, {
            schoolId: school.id,
            email: parsed.data.email,
            name: parsed.data.name,
            consent: personConsent(
              MarketingConsentSource.NEWSLETTER_SIGNUP,
              request.headers,
              parsed.data.consentWording,
            ),
            clock: deps.clock,
          });
          return respond(result, (value) => ({
            status: value.status,
            email: value.email,
          }));
        }
        // A learner's notification email unsubscribe link: the token is the
        // credential. A mailbox provider's one-click POST carries a form body,
        // which is ignored.
        if ((routeMatch = /^\/notification-emails\/unsubscribe\/([^/]+)$/.exec(route))) {
          const result = await unsubscribeNotificationEmails(
            deps.db,
            school.id,
            segment(1),
            deps.clock,
          );
          return respond(result);
        }
        if ((routeMatch = /^\/notification-emails\/resubscribe\/([^/]+)$/.exec(route))) {
          const parsed = notificationEmailResubscribeBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await resubscribeNotificationEmails(
            deps.db,
            school.id,
            segment(1),
            parsed.data.types,
            deps.clock,
          );
          return respond(result);
        }
        if (route === "/newsletter/confirm") {
          const parsed = newsletterConfirmBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await confirmNewsletterSubscription(
            deps.db,
            school.id,
            parsed.data.token,
            personConsent(MarketingConsentSource.NEWSLETTER_SIGNUP, request.headers),
          );
          return respond(result, (value) => value);
        }
        if ((routeMatch = /^\/checkout-sessions\/([^/]+)\/order-bump$/.exec(route))) {
          const bumpIp = request.headers[CLIENT_IP_HEADER];
          const result = await setCheckoutSessionOrderBump(
            deps.db,
            {
              schoolId: school.id,
              sessionPublicId: segment(1),
              learnerId: learner?.learner.id,
              clientIp: (Array.isArray(bumpIp) ? bumpIp[0] : bumpIp) ?? null,
            },
            deps.clock,
            deps.paymentProvider,
          );
          return respond(result);
        }
        if ((routeMatch = /^\/checkout-sessions\/([^/]+)\/coupon$/.exec(route))) {
          const parsed = applyCheckoutCouponBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const couponIp = request.headers[CLIENT_IP_HEADER];
          const result = await applyCheckoutSessionCoupon(
            deps.db,
            {
              schoolId: school.id,
              sessionPublicId: segment(1),
              code: parsed.data.code,
              learnerId: learner?.learner.id,
              clientIp: (Array.isArray(couponIp) ? couponIp[0] : couponIp) ?? null,
            },
            deps.clock,
            deps.paymentProvider,
          );
          return respond(result);
        }
        if (route === "/checkout-sessions") {
          const parsed = createCheckoutSessionBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await createCheckoutSession(
            deps.db,
            { schoolId: school.id, publicId: school.publicId },
            parsed.data.productId
              ? {
                  resourceType: "product",
                  resourcePublicId: parsed.data.productId,
                  planPublicId: parsed.data.planId,
                }
              : {
                  resourceType: "community",
                  resourcePublicId: parsed.data.communityId!,
                  planPublicId: parsed.data.planId,
                },
            deps.clock,
            learner?.learner.id,
            deps.paymentProvider,
          );
          return respond(result, (value) => value, 201);
        }
      }
      if (request.method === "DELETE") {
        if ((routeMatch = /^\/checkout-sessions\/([^/]+)\/order-bump$/.exec(route))) {
          const result = await removeCheckoutSessionOrderBump(
            deps.db,
            {
              schoolId: school.id,
              sessionPublicId: segment(1),
              learnerId: learner?.learner.id,
            },
            deps.clock,
            deps.paymentProvider,
          );
          return respond(result);
        }
        if ((routeMatch = /^\/checkout-sessions\/([^/]+)\/coupon$/.exec(route))) {
          const result = await removeCheckoutSessionCoupon(
            deps.db,
            {
              schoolId: school.id,
              sessionPublicId: segment(1),
              learnerId: learner?.learner.id,
            },
            deps.clock,
            deps.paymentProvider,
          );
          return respond(result);
        }
      }
      return errorResponse(createPlatformError("not_found"));
    }

    if (request.method === "POST" && path === "/v1/learner/auth/email-code") {
      const parsed = learnerEmailCodeBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const schoolPublicId = headerSchoolId(request.headers);
      if (!schoolPublicId) return errorResponse(createPlatformError("tenant_required"));
      const human = await verifyCaptcha(request.headers);
      if (!human.ok) return errorResponse(human.error);
      const result = await requestLearnerEmailCode(
        deps.db,
        {
          schoolPublicId,
          email: parsed.data.email,
          clientIp: clientIpFrom(request.headers),
        },
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/learner/auth/email-code/verify") {
      const parsed = learnerVerifyEmailCodeBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const schoolPublicId = headerSchoolId(request.headers);
      if (!schoolPublicId) return errorResponse(createPlatformError("tenant_required"));
      const requestId = requestIdFrom(request, deps);
      const result = await verifyLearnerEmailCode(
        deps.db,
        {
          schoolPublicId,
          email: parsed.data.email,
          code: parsed.data.code,
          clientIp: clientIpFrom(request.headers),
        },
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      emitSchoolTelemetry(deps, request, {
        requestId,
        schoolId: result.value.dto.schoolId,
        principalId: result.value.dto.id,
        learner: true,
      });
      return {
        status: 200,
        body: { ...result.value.dto, needsName: result.value.needsName },
        headers: {
          "Set-Cookie": learnerSessionCookieHeader(
            result.value.token,
            secureLearnerCookies,
          ),
        },
      };
    }
    if (request.method === "POST" && path === "/v1/learner/auth/google") {
      const parsed = learnerStartGoogleBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const schoolPublicId = headerSchoolId(request.headers);
      if (!schoolPublicId) return errorResponse(createPlatformError("tenant_required"));
      const result = await startLearnerGoogleSignIn(
        deps.db,
        {
          schoolPublicId,
          host: parsed.data.host,
          nonce: parsed.data.nonce,
          next: parsed.data.next,
          publicApiUrl: deps.auth.publicApiUrl,
        },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/learner/auth/sso") {
      const parsed = learnerStartSsoBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const schoolPublicId = headerSchoolId(request.headers);
      if (!schoolPublicId) return errorResponse(createPlatformError("tenant_required"));
      const clientIp = request.headers[CLIENT_IP_HEADER];
      const result = await startLearnerSsoSignIn(
        deps.db,
        {
          schoolPublicId,
          host: parsed.data.host,
          nonce: parsed.data.nonce,
          next: parsed.data.next,
          publicApiUrl: deps.auth.publicApiUrl,
          billing: deps.billing.billing,
          clientIp: Array.isArray(clientIp) ? clientIp[0] : clientIp,
        },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    // A visitor's cookie banner decision. Anyone on the school's site may
    // record one; a signed-in learner of the school is attached to it.
    if (request.method === "POST" && path === "/v1/learner/site/cookie-consent") {
      const parsed = recordCookieConsentBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const schoolPublicId = headerSchoolId(request.headers);
      if (!schoolPublicId) return errorResponse(createPlatformError("tenant_required"));
      const consentSchool = await loadSchoolByPublicId(deps.db, schoolPublicId);
      if (!consentSchool) return errorResponse(createPlatformError("not_found"));
      const clientIp = request.headers[CLIENT_IP_HEADER];
      const userAgent = request.headers["user-agent"];
      const result = await recordCookieConsent(
        deps.db,
        {
          schoolId: consentSchool.id,
          body: parsed.data,
          clientIp: (Array.isArray(clientIp) ? clientIp[0] : clientIp) ?? null,
          userAgent: (Array.isArray(userAgent) ? userAgent[0] : userAgent) ?? null,
          schoolAccountId:
            learnerAuth.kind === "authenticated" &&
            learnerAuth.value.school.id === consentSchool.id
              ? learnerAuth.value.schoolAccount.id
              : null,
        },
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/learner/auth/sign-out") {
      if (learnerAuth.kind === "authenticated") {
        await signOutLearner(deps.db, learnerAuth.value);
      }
      return {
        status: 204,
        body: undefined,
        headers: {
          "Set-Cookie": clearLearnerSessionCookieHeader(secureLearnerCookies),
        },
      };
    }
    if (path.startsWith("/v1/learner/")) {
      if (learnerAuth.kind !== "authenticated") {
        return errorResponse(
          learnerAuth.kind === "rejected"
            ? learnerAuth.error
            : createPlatformError("unauthenticated"),
        );
      }
      const schoolCheck = assertLearnerSchool(
        learnerAuth.value,
        headerSchoolId(request.headers),
      );
      if (!schoolCheck.ok) return errorResponse(schoolCheck.error);
      const requestId = requestIdFrom(request, deps);
      emitSchoolTelemetry(deps, request, {
        requestId,
        schoolId: learnerAuth.value.school.publicId,
        principalId: learnerAuth.value.learner.publicId,
        learner: true,
      });
      const learnerCommunityViewer = {
        kind: "learner" as const,
        schoolId: learnerAuth.value.school.id,
        schoolPublicId: learnerAuth.value.school.publicId,
        learnerId: learnerAuth.value.learner.id,
        learnerPublicId: learnerAuth.value.learner.publicId,
        authenticationMethod: learnerAuth.value.authenticationMethod,
      };
      const learnerCommunitySchool = {
        schoolId: learnerAuth.value.school.id,
        publicId: learnerAuth.value.school.publicId,
      };
      // A suspension or mute whose time is up ends before the community is
      // read, so the learner is back in on the dot, not at the next sweep.
      if (/^\/v1\/learner\/(communit|spaces|feed|conversations|direct-messages|unread-messages)/.test(path)) {
        await liftExpiredCommunityBans(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            schoolAccountId: learnerAuth.value.learner.id,
          },
          deps.clock,
        );
      }
      if (path === "/v1/learner/events" || path.startsWith("/v1/learner/events/")) {
        const eventResponse = await handleLearnerEventRequest(deps, request, path, query, {
          schoolId: learnerAuth.value.school.id,
          schoolAccountId: learnerAuth.value.learner.id,
          authenticationMethod: learnerAuth.value.authenticationMethod,
        });
        if (eventResponse) return eventResponse;
      }
      if (
        request.method === "POST" &&
        path === "/v1/learner/profile-media/upload-authorizations"
      ) {
        const parsed = learnerAvatarMediaAuthorizationBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await authorizeLearnerAvatarUpload(
          learnerCommunityViewer,
          deps.mediaLit,
          storageGate(storageDeps(deps)),
          deps.clock,
          parsed.data,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && path === "/v1/learner/profile-media") {
        const parsed = learnerAvatarMediaFinalizeBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await finalizeLearnerAvatarUpload(
          deps.db,
          learnerCommunityViewer,
          learnerAuth.value.school.publicId,
          deps.mediaLit,
          storageGate(storageDeps(deps)),
          deps.clock,
          requestId,
          parsed.data,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (
        request.method === "POST" &&
        path === "/v1/learner/community-media/upload-authorizations"
      ) {
        const parsed = learnerCommunityMediaAuthorizationBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        // Only members who can post may upload community media (S24).
        if (
          !(await learnerMayUploadCommunityMedia(
            deps.db,
            learnerAuth.value.school.id,
            learnerAuth.value.learner.id,
            learnerAuth.value.authenticationMethod,
          ))
        ) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await authorizeLearnerCommunityMediaUpload(
          learnerCommunityViewer,
          deps.mediaLit,
          storageGate(storageDeps(deps)),
          deps.clock,
          parsed.data,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && path === "/v1/learner/community-media") {
        const parsed = learnerCommunityMediaFinalizeBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await finalizeLearnerCommunityMediaUpload(
          deps.db,
          learnerCommunityViewer,
          learnerAuth.value.school.publicId,
          deps.mediaLit,
          storageGate(storageDeps(deps)),
          deps.clock,
          requestId,
          parsed.data,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/community-media") {
        const parsed = learnerCommunityMediaListQuerySchema.safeParse({
          search: query.get("search") ?? undefined,
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listLearnerCommunityMedia(
          deps.db,
          learnerCommunityViewer,
          learnerAuth.value.school.publicId,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/mention-suggestions") {
        const parsed = mentionSuggestionsQuerySchema.safeParse({
          search: query.get("search") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listMentionSuggestions(
          deps.db,
          learnerCommunityViewer,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/gifs") {
        const parsed = learnerGifSearchQuerySchema.safeParse({
          q: query.get("q") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        try {
          return { status: 200, body: await deps.gifs.search(parsed.data.q) };
        } catch {
          return {
            status: 502,
            body: { code: "internal_error", message: "Unable to search GIFs." },
          };
        }
      }
      if (request.method === "GET" && path === "/v1/learner/site/code-injection") {
        // Only the owner's own session gets code the plan keeps private (S25).
        const owner = await isSchoolOwnerAccount(
          deps.db,
          learnerAuth.value.school.id,
          learnerAuth.value.schoolAccount.id,
        );
        if (!owner) return errorResponse(createPlatformError("forbidden"));
        const injection = await getSchoolCodeInjection(
          deps.db,
          learnerAuth.value.school.id,
        );
        if (!injection.ok) return errorResponse(injection.error);
        const consentState = await loadCookieConsentState(
          deps.db,
          learnerAuth.value.school.id,
        );
        if (!consentState) return errorResponse(createPlatformError("not_found"));
        return {
          status: 200,
          body: {
            ...injection.value,
            // The banner the owner's own code runs behind.
            cookieConsent: publicCookieConsentFor(consentState, {
              codeVisible: true,
              privacyPublished: await hasPublishedPrivacyPage(
                deps.db,
                learnerAuth.value.school.id,
              ),
            }),
          },
        };
      }
      if (
        request.method === "POST" &&
        path === "/v1/learner/site/cookie-consent/link"
      ) {
        const parsed = linkCookieConsentBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const linked = await linkCookieConsents(deps.db, {
          schoolId: learnerAuth.value.school.id,
          schoolAccountId: learnerAuth.value.schoolAccount.id,
          consentId: parsed.data.consentId,
        });
        return { status: 200, body: { linked } };
      }
      if (request.method === "GET" && path === "/v1/learner/me") {
        let profile;
        try {
          profile = await readLearnerProfile(deps.db, deps.sendLit, {
            schoolId: learnerAuth.value.school.id,
            email: learnerAuth.value.schoolAccount.email,
          });
        } catch (profileErr) {
          console.error("[readLearnerProfile error]", profileErr);
          deps.observability?.captureException({
            error: profileErr,
            source: "learner.profile",
          });
        }
        return {
          status: 200,
          body: learnerMe(learnerAuth.value, profile),
        };
      }
      if (request.method === "PATCH" && path === "/v1/learner/me") {
        const parsed = updateLearnerProfileBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const { emailUpdatesWording, ...changes } = parsed.data;
        const result = await updateLearnerProfile(
          deps.db,
          learnerAuth.value,
          {
            ...changes,
            ...(changes.emailUpdatesEnabled !== undefined
              ? {
                  emailUpdatesConsent: personConsent(
                    MarketingConsentSource.LEARNER_PROFILE,
                    request.headers,
                    emailUpdatesWording,
                  ),
                }
              : {}),
          },
          deps.clock,
          requestId,
          deps.sendLit,
        );
        return result.ok
          ? {
              status: 200,
              body: result.value,
            }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && path === "/v1/learner/me/data-export") {
        const parsed = exportContactDataBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await exportOwnLearnerData(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            account: learnerAuth.value.schoolAccount,
            requestId,
          },
          parsed.data,
          deps.clock,
          { config: deps.sendLit },
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE" && path === "/v1/learner/me/deletion-request") {
        const result = await cancelLearnerAccountDeletionRequest(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            account: learnerAuth.value.schoolAccount,
            requestId,
          },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && path === "/v1/learner/me/deletion-request") {
        const result = await requestLearnerAccountDeletion(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            account: learnerAuth.value.schoolAccount,
            requestId,
          },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/notifications") {
        const parsed = notificationListQuerySchema.safeParse({
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listLearnerNotifications(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
          },
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/notification-preferences") {
        const result = await listLearnerNotificationPreferences(deps.db, {
          schoolId: learnerAuth.value.school.id,
          learnerId: learnerAuth.value.learner.id,
        });
        return { status: 200, body: result };
      }
      const learnerNotificationPreferenceMatch =
        /^\/v1\/learner\/notification-preferences\/([^/]+)$/.exec(path);
      if (request.method === "PATCH" && learnerNotificationPreferenceMatch) {
        const type = decodeURIComponent(learnerNotificationPreferenceMatch[1]!);
        const typeCheck = notificationPreferenceTypeSchema.safeParse(type);
        const parsed = updateNotificationPreferenceBodySchema.safeParse(
          request.body ?? {},
        );
        if (!typeCheck.success || !parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateLearnerNotificationPreference(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
          },
          typeCheck.data,
          parsed.data.appEnabled,
          parsed.data.emailEnabled,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (path === "/v1/learner/notification-settings") {
        const target = {
          schoolId: learnerAuth.value.school.id,
          schoolAccountId: learnerAuth.value.learner.id,
        };
        if (request.method === "GET") {
          return {
            status: 200,
            body: await getLearnerNotificationSettings(deps.db, target),
          };
        }
        if (request.method === "PATCH") {
          const parsed = updateLearnerNotificationSettingsBodySchema.safeParse(
            request.body ?? {},
          );
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          return {
            status: 200,
            body: await updateLearnerNotificationSettings(
              deps.db,
              target,
              parsed.data.emailDelivery,
              deps.clock,
            ),
          };
        }
      }
      const learnerNotificationReadMatch =
        /^\/v1\/learner\/notifications\/([^/]+)\/read$/.exec(path);
      if (request.method === "PATCH" && learnerNotificationReadMatch) {
        const result = await markLearnerNotificationRead(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
          },
          decodeURIComponent(learnerNotificationReadMatch[1]!),
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (
        request.method === "GET" &&
        path === "/v1/learner/push-subscriptions/config"
      ) {
        return { status: 200, body: getLearnerPushConfig() };
      }
      if (request.method === "POST" && path === "/v1/learner/push-subscriptions") {
        const parsed = learnerPushSubscriptionBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const userAgent = request.headers["user-agent"];
        const result = await saveLearnerPushSubscription(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
          },
          {
            ...parsed.data,
            userAgent: typeof userAgent === "string" ? userAgent : null,
          },
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (
        request.method === "POST" &&
        path === "/v1/learner/push-subscriptions/remove"
      ) {
        const parsed = removeLearnerPushSubscriptionBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await deleteLearnerPushSubscription(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
          },
          parsed.data.endpoint,
        );
        return { status: 200, body: result };
      }
      if (request.method === "POST" && path === "/v1/learner/notifications/read-all") {
        const result = await markAllLearnerNotificationsRead(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
          },
          deps.clock,
        );
        return { status: 200, body: result.value };
      }
      if (request.method === "GET" && path === "/v1/learner/communities") {
        const parsed = communityListQuerySchema.safeParse({
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listLearnerCommunities(
          deps.db,
          learnerCommunityViewer,
          { ...parsed.data, now: deps.clock.now() },
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/feed") {
        const parsed = learnerFeedQuerySchema.safeParse({
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
          spaceId: query.get("spaceId") ?? undefined,
          sort: query.get("sort") ?? undefined,
          period: query.get("period") ?? undefined,
          since: query.get("since") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listLearnerSpaceFeed(
          deps.db,
          learnerCommunityViewer,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && path === "/v1/learner/feed/seen") {
        const parsed = markLearnerFeedSeenBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await markLearnerFeedSeen(
          deps.db,
          learnerCommunityViewer,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/feed/search") {
        const parsed = learnerFeedSearchQuerySchema.safeParse({
          q: query.get("q") ?? undefined,
          spaceId: query.get("spaceId") ?? undefined,
          authorId: query.get("authorId") ?? undefined,
          sort: query.get("sort") ?? undefined,
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await searchLearnerFeed(
          deps.db,
          learnerCommunityViewer,
          parsed.data,
          deps.clock.now(),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/spaces") {
        const result = await listLearnerSpaces(deps.db, learnerCommunityViewer);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerFollowMatch = /^\/v1\/learner\/spaces\/([^/]+)\/follow$/.exec(path);
      if (learnerFollowMatch) {
        const spaceId = decodeURIComponent(learnerFollowMatch[1]!);
        if (request.method === "PUT") {
          const result = await followSpace(
            deps.db,
            learnerCommunityViewer,
            spaceId,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
        if (request.method === "DELETE") {
          const result = await unfollowSpace(
            deps.db,
            learnerCommunityViewer,
            spaceId,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
      }
      const learnerSpaceReportMatch = /^\/v1\/learner\/spaces\/([^/]+)\/reports$/.exec(
        path,
      );
      if (request.method === "POST" && learnerSpaceReportMatch) {
        const parsed = createCommunityReportBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await createLearnerSpaceReport(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerSpaceReportMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      const learnerSpacePostDetailMatch =
        /^\/v1\/learner\/spaces\/([^/]+)\/posts\/([^/]+)$/.exec(path);
      if (request.method === "GET" && learnerSpacePostDetailMatch) {
        const result = await getLearnerSpacePost(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerSpacePostDetailMatch[1]!),
          decodeURIComponent(learnerSpacePostDetailMatch[2]!),
          deps.clock.now(),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerSpacePostMatch = /^\/v1\/learner\/spaces\/([^/]+)\/posts$/.exec(
        path,
      );
      if (request.method === "POST" && learnerSpacePostMatch) {
        const parsed = createSpacePostBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await createLearnerSpacePost(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerSpacePostMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/products") {
        return {
          status: 200,
          body: {
            items: await listLearnerProducts(deps.db, {
              schoolId: learnerAuth.value.school.id,
              publicSchoolId: learnerAuth.value.school.publicId,
              learnerId: learnerAuth.value.learner.id,
              now: deps.clock.now(),
            }),
          },
        };
      }
      const learnerSubscriptionCancelMatch =
        /^\/v1\/learner\/products\/([^/]+)\/subscription\/cancel$/.exec(path);
      if (request.method === "POST" && learnerSubscriptionCancelMatch) {
        const result = await cancelLearnerProductSubscription(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            productPublicId: decodeURIComponent(learnerSubscriptionCancelMatch[1]!),
            requestId,
          },
          deps.clock,
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerScormRuntimeMatch =
        /^\/v1\/learner\/products\/([^/]+)\/lessons\/([^/]+)\/scorm\/runtime$/.exec(
          path,
        );
      if (learnerScormRuntimeMatch) {
        const input = {
          schoolId: learnerAuth.value.school.id,
          learnerId: learnerAuth.value.learner.id,
          productPublicId: decodeURIComponent(learnerScormRuntimeMatch[1]!),
          lessonPublicId: decodeURIComponent(learnerScormRuntimeMatch[2]!),
        };
        if (request.method === "GET") {
          const result = await getScormRuntimeState(deps.db, input, deps.clock.now());
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
        if (request.method === "POST") {
          const parsed = scormRuntimeUpdateBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const updates =
            "updates" in parsed.data
              ? parsed.data.updates
              : { [parsed.data.element]: parsed.data.value };
          const result = await updateScormRuntimeState(
            deps.db,
            input,
            updates,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
      }
      const learnerQuizEvaluationMatch =
        /^\/v1\/learner\/products\/([^/]+)\/lessons\/([^/]+)\/evaluation$/.exec(path);
      if (request.method === "GET" && learnerQuizEvaluationMatch) {
        const result = await readLatestQuizAttempt(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
            productPublicId: decodeURIComponent(learnerQuizEvaluationMatch[1]!),
            lessonPublicId: decodeURIComponent(learnerQuizEvaluationMatch[2]!),
          },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && learnerQuizEvaluationMatch) {
        const parsed = evaluateQuizBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await evaluateQuizLesson(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
            productPublicId: decodeURIComponent(learnerQuizEvaluationMatch[1]!),
            lessonPublicId: decodeURIComponent(learnerQuizEvaluationMatch[2]!),
          },
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const leaveCommunityMatch = /^\/v1\/learner\/communities\/([^/]+)\/leave$/.exec(
        path,
      );
      if (request.method === "POST" && leaveCommunityMatch) {
        const parsed = leaveCommunityBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await leaveCommunity(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(leaveCommunityMatch[1]!),
          deps.clock,
          requestId,
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityPlansMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/plans$/.exec(path);
      if (request.method === "GET" && learnerCommunityPlansMatch) {
        const result = await listLearnerCommunityPlans(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            learnerEmail: learnerAuth.value.learner.email,
            learnerName: learnerAuth.value.learner.name,
            requestId,
          },
          decodeURIComponent(learnerCommunityPlansMatch[1]!),
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 200, body: { items: result.value } }
          : errorResponse(result.error);
      }
      const learnerCommunityCheckoutMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/checkout$/.exec(path);
      if (request.method === "POST" && learnerCommunityCheckoutMatch) {
        const parsed = createLearnerCommunityCheckoutBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const rawIdempotency =
          request.headers["idempotency-key"] ?? request.headers["Idempotency-Key"];
        const idempotencyKey = Array.isArray(rawIdempotency)
          ? rawIdempotency[0]
          : rawIdempotency;
        if (!idempotencyKey) {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "idempotency_key_required" },
            }),
          );
        }
        const returnUrl = await checkoutReturnUrl(
          deps.db,
          learnerAuth.value.school.id,
          parsed.data.returnUrl,
          `${deps.auth.webOrigin.replace(/\/$/, "")}/community/checkout/complete`,
        );
        if (!returnUrl.ok) return errorResponse(returnUrl.error);
        const result = await startLearnerCommunityCheckout(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            learnerEmail: learnerAuth.value.learner.email,
            learnerName: learnerAuth.value.learner.name,
            requestId,
          },
          decodeURIComponent(learnerCommunityCheckoutMatch[1]!),
          {
            planPublicId: parsed.data.planId,
            joiningReason: parsed.data.joiningReason,
            idempotencyKey,
            couponCode: parsed.data.couponCode,
            returnUrl: returnUrl.value,
          },
          deps.clock,
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityCheckoutReadMatch =
        /^\/v1\/learner\/community-checkouts\/([^/]+)$/.exec(path);
      if (request.method === "GET" && learnerCommunityCheckoutReadMatch) {
        const result = await getLearnerCommunityCheckout(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            learnerEmail: learnerAuth.value.learner.email,
            learnerName: learnerAuth.value.learner.name,
            requestId,
          },
          decodeURIComponent(learnerCommunityCheckoutReadMatch[1]!),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerDirectoryMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/members$/.exec(path);
      if (request.method === "GET" && learnerDirectoryMatch) {
        const parsed = communityDirectoryQuerySchema.safeParse({
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
          search: query.get("search") ?? undefined,
          spaceId: query.get("spaceId") ?? undefined,
          planId: query.get("planId") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listCommunityDirectory(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerDirectoryMatch[1]!),
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerMemberModerationMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/members\/([^/]+)\/moderation$/.exec(path);
      if (request.method === "POST" && learnerMemberModerationMatch) {
        const parsed = moderateLearnerCommunityMemberBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await moderateLearnerCommunityMember(
          deps.db,
          learnerCommunityViewer,
          requestId,
          decodeURIComponent(learnerMemberModerationMatch[1]!),
          decodeURIComponent(learnerMemberModerationMatch[2]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerDirectoryMemberMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/members\/([^/]+)$/.exec(path);
      if (request.method === "GET" && learnerDirectoryMemberMatch) {
        const memberId = decodeURIComponent(learnerDirectoryMemberMatch[2]!);
        const result = await getCommunityMemberProfile(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerDirectoryMemberMatch[1]!),
          memberId,
        );
        if (!result.ok) return errorResponse(result.error);
        const canMessage = await canMessageMember(
          deps.db,
          learnerCommunityViewer,
          memberId,
          deps.clock,
        );
        return { status: 200, body: { ...result.value, canMessage } };
      }
      const learnerGamificationMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/gamification$/.exec(path);
      if (request.method === "GET" && learnerGamificationMatch) {
        const result = await getLearnerCommunityGamification(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerGamificationMatch[1]!),
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerLeaderboardMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/leaderboard$/.exec(path);
      if (request.method === "GET" && learnerLeaderboardMatch) {
        const parsed = communityLeaderboardQuerySchema.safeParse({
          period: query.get("period") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await getLearnerCommunityLeaderboard(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerLeaderboardMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerChallengeMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/challenges\/([^/]+)\/participation$/.exec(
          path,
        );
      if (
        learnerChallengeMatch &&
        (request.method === "PUT" || request.method === "DELETE")
      ) {
        const communityId = decodeURIComponent(learnerChallengeMatch[1]!);
        const challengeId = decodeURIComponent(learnerChallengeMatch[2]!);
        const result =
          request.method === "PUT"
            ? await joinLearnerCommunityChallenge(
                deps.db,
                learnerCommunityViewer,
                communityId,
                challengeId,
                deps.clock,
              )
            : await leaveLearnerCommunityChallenge(
                deps.db,
                learnerCommunityViewer,
                communityId,
                challengeId,
                deps.clock,
              );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityWelcomeMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/welcome$/.exec(path);
      if (request.method === "GET" && learnerCommunityWelcomeMatch) {
        const result = await getLearnerCommunityWelcome(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerCommunityWelcomeMatch[1]!),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH" && learnerCommunityWelcomeMatch) {
        const parsed = updateLearnerCommunityWelcomeBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateLearnerCommunityWelcome(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerCommunityWelcomeMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityProfileMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/profile$/.exec(path);
      if (request.method === "GET" && learnerCommunityProfileMatch) {
        const result = await getLearnerCommunityProfile(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerCommunityProfileMatch[1]!),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH" && learnerCommunityProfileMatch) {
        const parsed = updateLearnerCommunityProfileBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateLearnerCommunityProfile(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerCommunityProfileMatch[1]!),
          parsed.data,
          deps.clock,
          requestId,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityMatch = /^\/v1\/learner\/communities\/([^/]+)$/.exec(path);
      if (request.method === "GET" && learnerCommunityMatch) {
        const result = await getCommunity(
          deps.db,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityMatch[1]!),
          learnerCommunityViewer,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityPostMatch =
        /^\/v1\/learner\/community-posts\/([^/]+)$/.exec(path);
      if (learnerCommunityPostMatch && request.method === "GET") {
        const result = await getPost(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityPostMatch[1]!),
          deps.clock.now(),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (learnerCommunityPostMatch && request.method === "PATCH") {
        const parsed = updateLearnerCommunityPostBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await updatePost(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityPostMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (learnerCommunityPostMatch && request.method === "DELETE") {
        const result = await deletePost(
          deps.db,
          learnerCommunityViewer,
          learnerAuth.value.school.id,
          decodeURIComponent(learnerCommunityPostMatch[1]!),
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityCommentsMatch =
        /^\/v1\/learner\/community-posts\/([^/]+)\/comments$/.exec(path);
      if (learnerCommunityCommentsMatch && request.method === "GET") {
        const parsed = communityCommentListQuerySchema.safeParse({
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
          before: query.get("before") ?? undefined,
          commentId: query.get("commentId") ?? undefined,
        });
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await listComments(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityCommentsMatch[1]!),
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (learnerCommunityCommentsMatch && request.method === "POST") {
        const parsed = createCommunityCommentBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await createComment(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityCommentsMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityCommentMatch =
        /^\/v1\/learner\/community-comments\/([^/]+)$/.exec(path);
      if (learnerCommunityCommentMatch && request.method === "PATCH") {
        const parsed = updateCommunityCommentBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await updateComment(
          deps.db,
          learnerCommunityViewer,
          learnerAuth.value.school.id,
          decodeURIComponent(learnerCommunityCommentMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (learnerCommunityCommentMatch && request.method === "DELETE") {
        const result = await deleteComment(
          deps.db,
          learnerCommunityViewer,
          learnerAuth.value.school.id,
          decodeURIComponent(learnerCommunityCommentMatch[1]!),
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityReactionMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/reactions$/.exec(path);
      if (request.method === "POST" && learnerCommunityReactionMatch) {
        const parsed = communityReactionBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await toggleReaction(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityReactionMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerPollVoteMatch =
        /^\/v1\/learner\/community-posts\/([^/]+)\/poll\/vote$/.exec(path);
      if (request.method === "PUT" && learnerPollVoteMatch) {
        const parsed = voteCommunityPollBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await voteInCommunityPoll(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerPollVoteMatch[1]!),
          parsed.data.optionIds,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/unread-messages") {
        const result = await getLearnerUnreadMessages(
          deps.db,
          learnerCommunityViewer,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (path === "/v1/learner/conversations") {
        if (request.method === "GET") {
          const parsed = learnerConversationListQuerySchema.safeParse({
            cursor: query.get("cursor") ?? undefined,
            limit: query.get("limit") ?? undefined,
          });
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await listLearnerConversations(
            deps.db,
            learnerCommunityViewer,
            parsed.data,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
        if (request.method === "POST") {
          const parsed = startLearnerConversationBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await startLearnerConversation(
            deps.db,
            learnerCommunityViewer,
            parsed.data.memberId,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
      }
      const learnerConversationMatch =
        /^\/v1\/learner\/conversations\/([^/]+)(?:\/(messages|read))?$/.exec(path);
      if (learnerConversationMatch) {
        const conversationId = decodeURIComponent(learnerConversationMatch[1]!);
        const tail = learnerConversationMatch[2];
        if (request.method === "GET" && !tail) {
          const result = await getLearnerConversation(
            deps.db,
            learnerCommunityViewer,
            conversationId,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
        if (request.method === "GET" && tail === "messages") {
          const parsed = learnerDirectMessageListQuerySchema.safeParse({
            cursor: query.get("cursor") ?? undefined,
            limit: query.get("limit") ?? undefined,
          });
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await listLearnerDirectMessages(
            deps.db,
            learnerCommunityViewer,
            conversationId,
            parsed.data,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
        if (request.method === "POST" && tail === "messages") {
          const parsed = sendLearnerDirectMessageBodySchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            return errorResponse(createPlatformError("validation_failed"));
          }
          const result = await sendLearnerDirectMessage(
            deps.db,
            learnerCommunityViewer,
            conversationId,
            parsed.data,
            deps.clock,
          );
          return result.ok
            ? { status: 201, body: result.value }
            : errorResponse(result.error);
        }
        if (request.method === "POST" && tail === "read") {
          const result = await markLearnerConversationRead(
            deps.db,
            learnerCommunityViewer,
            conversationId,
            deps.clock,
          );
          return result.ok
            ? { status: 200, body: result.value }
            : errorResponse(result.error);
        }
      }
      const learnerDirectMessageReportMatch =
        /^\/v1\/learner\/direct-messages\/([^/]+)\/report$/.exec(path);
      if (request.method === "POST" && learnerDirectMessageReportMatch) {
        const parsed = reportLearnerDirectMessageBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await reportLearnerDirectMessage(
          deps.db,
          learnerCommunityViewer,
          decodeURIComponent(learnerDirectMessageReportMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      const learnerBlockMatch = /^\/v1\/learner\/blocked-members\/([^/]+)$/.exec(path);
      if (learnerBlockMatch && (request.method === "PUT" || request.method === "DELETE")) {
        const memberId = decodeURIComponent(learnerBlockMatch[1]!);
        const result =
          request.method === "PUT"
            ? await blockLearnerMember(deps.db, learnerCommunityViewer, memberId, deps.clock)
            : await unblockLearnerMember(deps.db, learnerCommunityViewer, memberId);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/saved-posts") {
        const parsed = learnerSavedPostsQuerySchema.safeParse({
          cursor: query.get("cursor") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listLearnerSavedPosts(
          deps.db,
          learnerCommunityViewer,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerSavePostMatch =
        /^\/v1\/learner\/community-posts\/([^/]+)\/save$/.exec(path);
      if (learnerSavePostMatch && (request.method === "PUT" || request.method === "DELETE")) {
        const postId = decodeURIComponent(learnerSavePostMatch[1]!);
        const result =
          request.method === "PUT"
            ? await saveLearnerPost(deps.db, learnerCommunityViewer, postId, deps.clock)
            : await unsaveLearnerPost(deps.db, learnerCommunityViewer, postId);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunitySubscriptionMatch =
        /^\/v1\/learner\/community-posts\/([^/]+)\/subscription$/.exec(path);
      if (request.method === "POST" && learnerCommunitySubscriptionMatch) {
        const parsed = communitySubscriptionBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await togglePostSubscription(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunitySubscriptionMatch[1]!),
          parsed.data.subscribed,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const learnerCommunityReportsMatch =
        /^\/v1\/learner\/communities\/([^/]+)\/reports$/.exec(path);
      if (request.method === "POST" && learnerCommunityReportsMatch) {
        const parsed = createCommunityReportBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await createReport(
          deps.db,
          learnerCommunityViewer,
          learnerCommunitySchool,
          decodeURIComponent(learnerCommunityReportsMatch[1]!),
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/purchases") {
        return {
          status: 200,
          body: {
            items: await listLearnerPurchases(deps.db, {
              schoolId: learnerAuth.value.school.id,
              schoolAccountId: learnerAuth.value.learner.id,
              now: deps.clock.now(),
            }),
          },
        };
      }
      if (request.method === "GET" && path === "/v1/learner/certificates") {
        return {
          status: 200,
          body: {
            items: await listLearnerCertificates(deps.db, {
              schoolId: learnerAuth.value.school.id,
              learnerId: learnerAuth.value.learner.id,
              publicSchoolId: learnerAuth.value.school.publicId,
            }),
          },
        };
      }
      if (request.method === "POST" && path === "/v1/learner/memberships") {
        const parsed = createLearnerMembershipBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) return errorResponse(createPlatformError("validation_failed"));
        const productId = parsed.data.productId;
        const result = await enrolLearnerThemselves(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            actorId: learnerAuth.value.learner.publicId,
            productPublicId: productId,
            requestId,
          },
          deps.clock,
        );
        if (!result.ok) return errorResponse(result.error);
        await recordLearnerMarketingChoice(
          deps,
          learnerAuth.value,
          request.headers,
          parsed.data,
        );
        return { status: 201, body: result.value };
      }
      const learnerDownloadLinkMatch =
        /^\/v1\/learner\/products\/([^/]+)\/download$/.exec(path);
      if (request.method === "POST" && learnerDownloadLinkMatch) {
        const parsed = createLearnerDownloadLinkBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await createLearnerDownloadLink(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
            productPublicId: decodeURIComponent(learnerDownloadLinkMatch[1]!),
            actorId: learnerAuth.value.learner.publicId,
            requestId,
          },
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      const checkoutSessionStartMatch =
        /^\/v1\/learner\/checkout-sessions\/([^/]+)\/checkout$/.exec(path);
      if (request.method === "POST" && checkoutSessionStartMatch) {
        const parsed = startCheckoutSessionBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const returnUrl = await checkoutReturnUrl(
          deps.db,
          learnerAuth.value.school.id,
          parsed.data.returnUrl,
          `${deps.auth.webOrigin.replace(/\/$/, "")}/checkout`,
        );
        if (!returnUrl.ok) return errorResponse(returnUrl.error);
        const result = await startCheckoutSession(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            learnerEmail: learnerAuth.value.learner.email,
            learnerName: learnerAuth.value.learner.name,
            requestId,
          },
          {
            sessionPublicId: decodeURIComponent(checkoutSessionStartMatch[1]!),
            returnUrl: returnUrl.value,
            joiningReason: parsed.data.joiningReason,
          },
          deps.clock,
          deps.paymentProvider,
        );
        if (result.ok) {
          // The marketing choice is its own, made when the learner submits
          // the form, whether or not the payment goes through afterwards.
          await recordLearnerMarketingChoice(
            deps,
            learnerAuth.value,
            request.headers,
            parsed.data,
          );
        }
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && path === "/v1/learner/checkout") {
        const parsed = createLearnerCheckoutBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const rawIdempotency =
          request.headers["idempotency-key"] ?? request.headers["Idempotency-Key"];
        const idempotencyKey = Array.isArray(rawIdempotency)
          ? rawIdempotency[0]
          : rawIdempotency;
        if (!idempotencyKey) {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "idempotency_key_required" },
            }),
          );
        }
        const returnUrl = await checkoutReturnUrl(
          deps.db,
          learnerAuth.value.school.id,
          parsed.data.returnUrl,
          `${deps.auth.webOrigin.replace(/\/$/, "")}/checkout/complete`,
        );
        if (!returnUrl.ok) return errorResponse(returnUrl.error);
        const result = await startLearnerCheckout(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            learnerEmail: learnerAuth.value.learner.email,
            learnerName: learnerAuth.value.learner.name,
            requestId,
          },
          {
            planPublicId: parsed.data.planId,
            idempotencyKey,
            returnUrl: returnUrl.value,
            couponCode: parsed.data.couponCode,
          },
          deps.clock,
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      const checkoutMatch = /^\/v1\/learner\/checkouts\/([^/]+)$/.exec(path);
      if (request.method === "GET" && checkoutMatch) {
        const result = await getLearnerCheckout(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            publicSchoolId: learnerAuth.value.school.publicId,
            learnerId: learnerAuth.value.learner.id,
            learnerPublicId: learnerAuth.value.learner.publicId,
            learnerEmail: learnerAuth.value.learner.email,
            learnerName: learnerAuth.value.learner.name,
            requestId,
          },
          decodeURIComponent(checkoutMatch[1]!),
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "GET" && path === "/v1/learner/progress") {
        const productId = query.get("productId");
        if (!productId) return errorResponse(createPlatformError("validation_failed"));
        const result = await listLearnerProgress(deps.db, {
          schoolId: learnerAuth.value.school.id,
          learnerId: learnerAuth.value.learner.id,
          productPublicId: productId,
        });
        return result.ok
          ? { status: 200, body: { items: result.value } }
          : errorResponse(result.error);
      }
      const completeMatch = /^\/v1\/learner\/lessons\/([^/]+)\/complete$/.exec(path);
      if (request.method === "POST" && completeMatch) {
        const result = await completeLesson(
          deps.db,
          {
            schoolId: learnerAuth.value.school.id,
            learnerId: learnerAuth.value.learner.id,
            actorId: learnerAuth.value.learner.publicId,
            lessonPublicId: decodeURIComponent(completeMatch[1]!),
            requestId,
          },
          deps.clock,
        );
        if (!result.ok) return errorResponse(result.error);
        return { status: 200, body: result.value };
      }
      return errorResponse(createPlatformError("not_found"));
    }

    const auth =
      options.authenticated ??
      (await authenticateHttpRequest(requestHeaders(request), deps));
    if (auth.kind !== "authenticated") {
      const error =
        auth.kind === "rejected" ? auth.error : createPlatformError("unauthenticated");
      const retryAfter = error.safeDetails?.retryAfterSeconds;
      const response = errorResponse(
        error.code === "rate_limited" ? createPlatformError("rate_limited") : error,
      );
      return typeof retryAfter === "number"
        ? { ...response, headers: { "Retry-After": String(retryAfter) } }
        : response;
    }
    // Fail-closed operation policy: the credential kind must be allowed for
    // the contract operation this request maps to before any handler runs.
    const credentialDenied = authorizeOperationCredential(
      resolveOperationId(request.method, path),
      auth.credential.kind as CredentialKind,
      // The only authenticated route outside the contract: it switches the
      // browser session's selected school.
      { internalRoute: request.method === "POST" && path === "/api/school/select" },
    );
    if (credentialDenied) return errorResponse(credentialDenied);
    // Operations such as handing over a school need a fresh sign-in, so a
    // stolen or long-lived session can't run them on its own. The credential
    // gate above already refused every other kind the operation doesn't allow.
    const operationPolicy = getOperationPolicy(
      resolveOperationId(request.method, path) ?? "",
    );
    if (
      operationPolicy &&
      "recentAuthentication" in operationPolicy &&
      operationPolicy.recentAuthentication &&
      auth.credential.kind === "session" &&
      !(await hasRecentAuthentication(deps.auth, requestHeaders(request), deps.clock))
    ) {
      return errorResponse(
        createPlatformError("forbidden", {
          safeDetails: { reason: "recent_authentication_required" },
        }),
      );
    }

    if (request.method === "POST" && path === "/api/school/select") {
      const schoolId =
        request.body &&
        typeof request.body === "object" &&
        typeof (request.body as { schoolId?: unknown }).schoolId === "string"
          ? (request.body as { schoolId: string }).schoolId
          : "";
      if (!schoolId) return errorResponse(createPlatformError("validation_failed"));
      const resolved = await resolveSchoolContext({
        db: deps.db,
        clock: deps.clock,
        principalId: auth.principalId,
        credential: auth.credential,
        requestedPublicSchoolId: schoolId,
      });
      if (!resolved.ok) return errorResponse(resolved.error);
      const requestId = readOrCreateRequestId(
        typeof request.headers["x-request-id"] === "string"
          ? request.headers["x-request-id"]
          : undefined,
        deps.clock,
      );
      await deps.db.transaction(async (tx) => {
        await tx
          .delete(schema.selectedSchools)
          .where(eq(schema.selectedSchools.userId, auth.principalId));
        await tx.insert(schema.selectedSchools).values({
          userId: auth.principalId,
          schoolId: resolved.value.schoolId,
        });
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(deps.clock),
          schoolId: resolved.value.schoolId,
          actorId: auth.principalId,
          action: "school.selected",
          resourceType: "school",
          resourceId: resolved.value.publicId,
          requestId,
          createdAt: deps.clock.now(),
        });
      });
      return { status: 204, body: undefined };
    }
    if (request.method === "GET" && path === "/v1/schools") {
      const [items, canCreate] = await Promise.all([
        listSchoolsForUser(deps.db, auth.principalId),
        canCreateSchool(deps.db, auth.principalId, deps.billingMode),
      ]);
      return { status: 200, body: { items, canCreateSchool: canCreate } };
    }
    if (request.method === "GET" && path === "/v1/billing/catalog") {
      if (deps.billingMode === "cloud") {
        await deps.billing.billing.recordRequestedCatalog();
        await deps.billing.billing.verifyRequestedCatalog();
      }
      // Each offer shows the trial this account's checkout would get.
      const catalog = await readPublicBillingCatalog(
        deps.billing.billing,
        deps.billingMode === "cloud"
          ? { trialDays: await accountTrialDays(deps.db, auth.principalId) }
          : {},
      );
      return { status: 200, body: catalog };
    }
    if (request.method === "POST" && path === "/v1/schools") {
      const parsed = createSchoolBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      if (!isSchoolCurrency(parsed.data.currency)) {
        return errorResponse(currencyNotSupported());
      }
      // A classic-app school's subdomain is taken. Checked here, not in
      // createSchool, so staff imports of classic schools still work.
      if ((await legacySubdomainsAmong([parsed.data.subdomain])).size > 0) {
        return errorResponse(
          createPlatformError("conflict", {
            safeDetails: { reason: "subdomain_taken" },
          }),
        );
      }
      const requestId = requestIdFrom(request, deps);
      const result = await createSchool(
        deps.db,
        {
          name: parsed.data.name,
          subdomain: parsed.data.subdomain,
          locale: parsed.data.locale,
          currency: parsed.data.currency,
          principalId: auth.principalId,
          requestId,
          billingMode: deps.billingMode,
        },
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      emitSchoolTelemetry(deps, request, {
        requestId,
        schoolId: result.value.id,
        principalId: auth.principalId,
      });
      identifySchoolGroup(result.value.id, {
        name: result.value.name,
        status: result.value.status,
        billing_mode: deps.billingMode,
      });
      trackProductEvent({
        event: ProductEvent.SCHOOL_CREATED,
        userId: auth.principalId,
        schoolId: result.value.id,
        properties: { status: result.value.status, billing_mode: deps.billingMode },
      });
      if (deps.observability) {
        void processNextIntegrationJob(
          deps.db,
          deps.clock,
          deps.observability.logger,
        ).catch((error) => {
          deps.observability?.captureException({
            error,
            source: "school.website-provisioning",
          });
        });
      }
      return { status: 201, body: result.value };
    }
    if (request.method === "GET" && path === "/v1/schools/subdomain-availability") {
      const parsed = schoolSubdomainAvailabilityQuerySchema.safeParse({
        subdomain: query.get("subdomain") ?? "",
      });
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      return {
        status: 200,
        body: await checkSchoolSubdomain(
          deps.db,
          parsed.data.subdomain,
          auth.principalId,
          deps.clock.now(),
        ),
      };
    }
    if (path === "/v1/marketing-preference" && request.method === "GET") {
      return {
        status: 200,
        body: await getMarketingPreference(marketingDeps(deps), auth.principalId),
      };
    }
    if (path === "/v1/marketing-preference" && request.method === "PUT") {
      const parsed = updateMarketingPreferenceBodySchema.safeParse(request.body);
      if (!parsed.success) return errorResponse(createPlatformError("validation_failed"));
      const result = await updateMarketingPreference(
        marketingDeps(deps),
        auth.principalId,
        parsed.data.subscribed,
      );
      return result.ok ? { status: 200, body: result.value } : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/ai-connections") {
      return {
        status: 200,
        body: {
          mcpUrl: deps.auth.mcpResource,
          items: await listAiConnections(deps.db, auth.principalId, deps.clock),
        },
      };
    }
    const aiConnectionMatch = /^\/v1\/ai-connections\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && aiConnectionMatch) {
      const result = await disconnectAiConnection(
        deps.db,
        auth.principalId,
        decodeURIComponent(aiConnectionMatch[1]!),
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/invitations/accept") {
      const input = request.body as { token?: unknown; email?: unknown } | undefined;
      if (typeof input?.token !== "string" || typeof input.email !== "string") {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await acceptInvitation(
        deps.db,
        {
          requestId: readOrCreateRequestId(
            typeof request.headers["x-request-id"] === "string"
              ? request.headers["x-request-id"]
              : undefined,
            deps.clock,
          ),
          principalId: auth.principalId,
          tenantId: null,
          credential: auth.credential,
          permissions: new Set(),
        },
        input.token,
        input.email,
        deps.clock,
      );
      return result.ok ? { status: 200, body: result } : errorResponse(result.error);
    }
    if (
      request.method === "POST" &&
      (path === "/v1/team-invitations/preview" ||
        path === "/v1/team-invitations/accept" ||
        path === "/v1/team-invitations/reject")
    ) {
      const input = request.body as
        | { invitationId?: unknown; token?: unknown }
        | undefined;
      if (typeof input?.invitationId !== "string" || typeof input.token !== "string") {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const invitationContext = {
        requestId: requestIdFrom(request, deps),
        principalId: auth.principalId,
        tenantId: null,
        credential: auth.credential,
        permissions: new Set<CourseLitPermission>(),
      };
      if (path === "/v1/team-invitations/preview") {
        const result = await previewInvitation(
          deps.db,
          invitationContext,
          input.invitationId,
          input.token,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (path === "/v1/team-invitations/reject") {
        const result = await rejectInvitation(
          deps.db,
          invitationContext,
          input.invitationId,
          input.token,
          deps.clock,
        );
        return result.ok
          ? { status: 204, body: undefined }
          : errorResponse(result.error);
      }
      const result = await acceptInvitation(
        deps.db,
        invitationContext,
        input.token,
        undefined,
        deps.clock,
        input.invitationId,
      );
      return result.ok ? { status: 200, body: result } : errorResponse(result.error);
    }

    const school = await resolveSchoolContext({
      db: deps.db,
      clock: deps.clock,
      principalId: auth.principalId,
      credential: auth.credential,
      requestedPublicSchoolId: headerSchoolId(request.headers),
    });
    if (!school.ok) return errorResponse(school.error);
    staffSchool.publicId = school.value.publicId;

    const context: PlatformRequestContext<string, string, CourseLitPermission> = {
      requestId: requestIdFrom(request, deps),
      principalId: auth.principalId,
      tenantId: school.value.schoolId,
      credential: auth.credential,
      permissions: school.value.permissions,
    };
    /** Adds an audit log entry for a change made in this request. */
    const auditChange = (action: string, resourceType: string, resourceId: string) =>
      recordAuditEvent(
        deps.db,
        {
          actorId: context.principalId,
          requestId: context.requestId,
          schoolId: context.tenantId!,
          action,
          resourceType,
          resourceId,
        },
        deps.clock,
      );
    emitSchoolTelemetry(deps, request, {
      requestId: context.requestId,
      schoolId: school.value.publicId,
      principalId: auth.principalId,
    });

    // The operation policy decides who may call a school operation; handlers
    // below must not be the only thing standing between a caller and it.
    const policyOperationId = resolveOperationId(request.method, path);
    if (
      policyOperationId &&
      !operationPermissionsAllow(policyOperationId, {
        permissions: context.permissions,
        isOwner: school.value.isOwner,
      })
    ) {
      return errorResponse(createPlatformError("forbidden"));
    }
    // A read-only or offline school lets staff do only what its state allows
    // (school-state.ts). Checked after permissions, so a refusal never tells
    // someone without access what state the school is in.
    if (
      !schoolStateAllows({
        status: school.value.status,
        actor: school.value.isOwner ? "owner" : "team",
        method: request.method,
        operationId: policyOperationId,
      })
    ) {
      return errorResponse(schoolStateError(school.value.status));
    }

    if (request.method === "GET" && path === "/v1/notification-preferences") {
      const result = await listStaffNotificationPreferences(deps.db, {
        schoolId: context.tenantId!,
        adminUserId: context.principalId,
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const staffNotificationPreferenceMatch =
      /^\/v1\/notification-preferences\/([^/]+)$/.exec(path);
    if (request.method === "PATCH" && staffNotificationPreferenceMatch) {
      const parsed = updateNotificationPreferenceBodySchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateStaffNotificationPreference(
        deps.db,
        { schoolId: context.tenantId!, adminUserId: context.principalId },
        decodeURIComponent(staffNotificationPreferenceMatch[1]!),
        parsed.data.appEnabled,
        parsed.data.emailEnabled,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/support/chat") {
      return { status: 200, body: deps.supportChat.settings() };
    }
    if (request.method === "POST" && path === "/v1/support/sessions") {
      const parsed = createSupportSessionBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await startSupportSession(deps.db, deps.supportChat, {
        schoolId: context.tenantId!,
        userId: context.principalId,
        page: parsed.data.page,
        error: parsed.data.error,
        userAgent:
          typeof request.headers["user-agent"] === "string"
            ? request.headers["user-agent"].slice(0, 500)
            : undefined,
      });
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/notifications") {
      const parsed = notificationListQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
      });
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await listAdminNotifications(
        deps.db,
        { schoolId: context.tenantId!, adminUserId: context.principalId },
        parsed.data,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const adminNotificationReadMatch = /^\/v1\/notifications\/([^/]+)\/read$/.exec(
      path,
    );
    if (request.method === "PATCH" && adminNotificationReadMatch) {
      const result = await markAdminNotificationRead(
        deps.db,
        { schoolId: context.tenantId!, adminUserId: context.principalId },
        decodeURIComponent(adminNotificationReadMatch[1]!),
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/notifications/read-all") {
      const result = await markAllAdminNotificationsRead(
        deps.db,
        { schoolId: context.tenantId!, adminUserId: context.principalId },
        deps.clock,
      );
      return { status: 200, body: result.value };
    }

    const updateSchoolMatch = /^\/v1\/schools\/([^/]+)$/.exec(path);
    // Website / Pages
    if (
      (request.method === "GET" || request.method === "POST") &&
      path === "/v1/school/website/pages"
    ) {
      const requiredPerm =
        request.method === "POST" ? "storefront:write" : "storefront:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "POST") {
        const parsed = createSchoolWebsitePageBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await createWebsitePage(
          deps.db,
          context.tenantId!,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      return {
        status: 200,
        body: { items: await listWebsitePages(deps.db, context.tenantId!) },
      };
    }
    // Website / Branding
    if (
      (request.method === "GET" || request.method === "PATCH") &&
      path === "/v1/school/website/branding"
    ) {
      const requiredPerm =
        request.method === "PATCH" ? "storefront:write" : "storefront:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "PATCH") {
        const parsed = updateSchoolWebsiteBrandingBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateWebsiteBranding(
          deps.db,
          context.tenantId!,
          parsed.data,
          deps.clock,
        );
        if (!result.ok) return errorResponse(result.error);
        await auditChange("website_branding.updated", "school", school.value.publicId);
        return { status: 200, body: result.value };
      }
      return {
        status: 200,
        body: await getWebsiteBranding(deps.db, context.tenantId!, deps.clock),
      };
    }

    // Website / Blogs
    if (
      (request.method === "GET" || request.method === "POST") &&
      path === "/v1/school/website/blogs"
    ) {
      const requiredPerm =
        request.method === "POST" ? "storefront:write" : "storefront:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "POST") {
        const parsed = createSchoolWebsiteBlogBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await createBlogPost(
          deps.db,
          context.tenantId!,
          { title: parsed.data.title, authorUserId: context.principalId },
          deps.clock,
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
      return {
        status: 200,
        body: { items: await listBlogPosts(deps.db, context.tenantId!) },
      };
    }
    // Website / Branding themes
    if (
      (request.method === "GET" || request.method === "POST") &&
      path === "/v1/school/website/branding/themes"
    ) {
      const requiredPerm =
        request.method === "POST" ? "storefront:write" : "storefront:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "POST") {
        const parsed = createSchoolWebsiteThemeBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const theme = await createWebsiteTheme(
          deps.db,
          context.tenantId!,
          parsed.data,
          deps.clock,
        );
        await auditChange("website_theme.created", "website_theme", theme.themeId);
        return { status: 201, body: theme };
      }
      return {
        status: 200,
        body: { items: await listWebsiteThemes(deps.db, context.tenantId!) },
      };
    }

    const websiteThemeMatch = /^\/v1\/school\/website\/branding\/themes\/([^/]+)$/.exec(
      path,
    );
    if (request.method === "PATCH" && websiteThemeMatch) {
      if (!context.permissions.has("storefront:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = updateSchoolWebsiteThemeBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateWebsiteTheme(
        deps.db,
        context.tenantId!,
        decodeURIComponent(websiteThemeMatch[1]!),
        parsed.data,
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      await auditChange("website_theme.updated", "website_theme", result.value.themeId);
      return { status: 200, body: result.value };
    }

    const websitePageMatch = /^\/v1\/school\/website\/pages\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && websitePageMatch) {
      const result = await deleteWebsitePage(
        deps.db,
        deps.mediaLit,
        {
          schoolId: context.tenantId!,
          actorId: context.principalId,
          requestId: context.requestId,
        },
        decodeURIComponent(websitePageMatch[1]!),
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if ((request.method === "GET" || request.method === "PATCH") && websitePageMatch) {
      const requiredPerm =
        request.method === "PATCH" ? "storefront:write" : "storefront:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const pageId = decodeURIComponent(websitePageMatch[1]!);
      if (request.method === "PATCH") {
        const parsed = updateSchoolWebsitePageBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateWebsitePage(
          deps.db,
          context.tenantId!,
          pageId,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const result = await getWebsitePage(
        deps.db,
        context.tenantId!,
        pageId,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const discardWebsitePageMatch =
      /^\/v1\/school\/website\/pages\/([^/]+)\/discard-draft$/.exec(path);
    if (request.method === "POST" && discardWebsitePageMatch) {
      if (!context.permissions.has("storefront:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = websiteDraftActionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await discardWebsitePageDraft(
        deps.db,
        context.tenantId!,
        decodeURIComponent(discardWebsitePageMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const websiteBlogMatch = /^\/v1\/school\/website\/blogs\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && websiteBlogMatch) {
      const result = await deleteBlogPost(
        deps.db,
        deps.mediaLit,
        {
          schoolId: context.tenantId!,
          actorId: context.principalId,
          requestId: context.requestId,
        },
        decodeURIComponent(websiteBlogMatch[1]!),
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if ((request.method === "GET" || request.method === "PATCH") && websiteBlogMatch) {
      const requiredPerm =
        request.method === "PATCH" ? "storefront:write" : "storefront:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const blogId = decodeURIComponent(websiteBlogMatch[1]!);
      if (request.method === "PATCH") {
        const parsed = updateSchoolWebsiteBlogBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateBlogPost(
          deps.db,
          context.tenantId!,
          blogId,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const result = await getBlogPost(deps.db, context.tenantId!, blogId);
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const unpublishWebsiteBlogMatch =
      /^\/v1\/school\/website\/blogs\/([^/]+)\/unpublish$/.exec(path);
    if (request.method === "POST" && unpublishWebsiteBlogMatch) {
      if (!context.permissions.has("storefront:publish")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await unpublishBlogPost(
        deps.db,
        context.tenantId!,
        decodeURIComponent(unpublishWebsiteBlogMatch[1]!),
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const discardWebsiteBlogMatch =
      /^\/v1\/school\/website\/blogs\/([^/]+)\/discard-draft$/.exec(path);
    if (request.method === "POST" && discardWebsiteBlogMatch) {
      if (!context.permissions.has("storefront:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = websiteDraftActionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await discardBlogPostDraft(
        deps.db,
        context.tenantId!,
        decodeURIComponent(discardWebsiteBlogMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const publishWebsitePageMatch =
      /^\/v1\/school\/website\/pages\/([^/]+)\/publish$/.exec(path);
    if (request.method === "POST" && publishWebsitePageMatch) {
      if (!context.permissions.has("storefront:publish")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = websiteDraftActionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await publishWebsitePage(
        deps.db,
        context.tenantId!,
        decodeURIComponent(publishWebsitePageMatch[1]!),
        parsed.data,
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      trackProductEvent({
        event: ProductEvent.WEBSITE_PAGE_PUBLISHED,
        userId: context.principalId,
        schoolId: school.value.publicId,
      });
      await auditChange("website_page.published", "website_page", result.value.pageId);
      return { status: 200, body: result.value };
    }
    const publishWebsiteBlogMatch =
      /^\/v1\/school\/website\/blogs\/([^/]+)\/publish$/.exec(path);
    if (request.method === "POST" && publishWebsiteBlogMatch) {
      if (!context.permissions.has("storefront:publish")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const blogId = decodeURIComponent(publishWebsiteBlogMatch[1]!);
      const parsed = websiteDraftActionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await publishBlogPost(
        deps.db,
        context.tenantId!,
        blogId,
        parsed.data,
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      await auditChange("blog_post.published", "blog_post", result.value.blogId);
      return { status: 200, body: result.value };
    }
    if (request.method === "PATCH" && updateSchoolMatch) {
      if (!context.permissions.has("school:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (decodeURIComponent(updateSchoolMatch[1]!) !== school.value.publicId) {
        return errorResponse(createPlatformError("tenant_forbidden"));
      }
      const parsed = updateSchoolBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      if (parsed.data.currency && !isSchoolCurrency(parsed.data.currency)) {
        return errorResponse(currencyNotSupported());
      }
      // Removing the badge needs a paid plan (or OSS); a trial can't.
      if (
        parsed.data.hideCourseLitBranding === true &&
        !(await schoolHasFeature(
          deps.billing.billing,
          context.tenantId!,
          REMOVE_BRANDING_FEATURE,
          deps.db,
          deps.clock.now(),
        ))
      ) {
        return errorResponse(
          createPlatformError("forbidden", {
            safeDetails: { reason: "plan_required" },
          }),
        );
      }
      const result = await updateSchool(
        deps.db,
        {
          schoolId: context.tenantId!,
          actorId: context.principalId,
          locale: parsed.data.locale,
          currency: parsed.data.currency,
          timeZone: parsed.data.timeZone,
          hideCourseLitBranding: parsed.data.hideCourseLitBranding,
          hideFromSearch: parsed.data.hideFromSearch,
          blockAiTraining: parsed.data.blockAiTraining,
          redirectDefaultDomain: parsed.data.redirectDefaultDomain,
          checkoutMarketingBox: parsed.data.checkoutMarketingBox,
          learnerUploadLimitBytes: parsed.data.learnerUploadLimitBytes,
          requestId: context.requestId,
        },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (path === "/v1/school/payment-settings") {
      if (!context.permissions.has("commerce:manage")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "GET") {
        const result = await getSchoolPaymentSettings(
          deps.db,
          context.tenantId!,
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        const parsed = updateSchoolPaymentSettingsBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await updateSchoolPaymentSettings(
          deps.db,
          {
            schoolId: context.tenantId!,
            actorId: context.principalId,
            settings: parsed.data,
            requestId: context.requestId,
          },
          deps.clock,
          deps.paymentProvider,
        );
        if (result.ok && parsed.data.provider) {
          trackProductEvent({
            event: ProductEvent.PAYMENTS_CONNECTED,
            userId: context.principalId,
            schoolId: school.value.publicId,
            properties: { provider: parsed.data.provider },
          });
        }
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }

    if (request.method === "GET" && path === "/v1/school/plan-features") {
      const [features, maxUpload] = await Promise.all([
        schoolPlanFeatureList(
          deps.billing.billing,
          context.tenantId!,
          deps.db,
          deps.clock.now(),
        ),
        maxUploadBytes(storageDeps(deps), context.tenantId!),
      ]);
      // Unreadable billing reads as no limit here; the upload itself is still refused.
      return { status: 200, body: { features, maxUploadBytes: maxUpload ?? null } };
    }
    if (request.method === "GET" && path === "/v1/school/audit-events") {
      const parsed = auditEventListQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      if (
        !(await schoolHasFeature(
          deps.billing.billing,
          context.tenantId!,
          AUDIT_LOG_FEATURE,
          deps.db,
          deps.clock.now(),
        ))
      ) {
        return errorResponse(
          createPlatformError("forbidden", {
            safeDetails: { reason: "plan_required" },
          }),
        );
      }
      const result = await listAuditEvents(deps.db, {
        schoolId: context.tenantId!,
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
        // Billing events are the owner's, in a browser session only (S9, S30).
        includeBilling: school.value.isOwner && context.credential.kind === "session",
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (path === "/v1/school/code-injection") {
      const requiredPerm = request.method === "PATCH" ? "school:write" : "school:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "GET") {
        const result = await getSchoolCodeInjection(deps.db, context.tenantId!);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        const parsed = updateSchoolCodeInjectionBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await updateSchoolCodeInjection(
          deps.db,
          {
            schoolId: context.tenantId!,
            actorId: context.principalId,
            codeSnippets: parsed.data.codeSnippets,
            requestId: context.requestId,
          },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }
    if (path === "/v1/school/cookie-consent") {
      const requiredPerm = request.method === "PATCH" ? "school:write" : "school:read";
      if (!context.permissions.has(requiredPerm)) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (request.method === "GET") {
        const result = await getCookieConsentSettings(deps.db, context.tenantId!);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        const parsed = updateCookieConsentSettingsBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await updateCookieConsentSettings(
          deps.db,
          {
            schoolId: context.tenantId!,
            actorId: context.principalId,
            body: parsed.data,
            requestId: context.requestId,
          },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }

    // ---------------------------------------------------------------------------
    // Mailing, Tags, Segments, Subscribers, Sequences & Templates
    // ---------------------------------------------------------------------------
    if (request.method === "GET" && path === "/v1/school/mails/delivery") {
      return {
        status: 200,
        body: await schoolEmailSender(deps.db, context.tenantId!),
      };
    }
    if (path === "/v1/school/mails/newsletter-signup") {
      if (request.method === "GET") {
        return {
          status: 200,
          body: await getNewsletterSignupSettings(deps.db, context.tenantId!),
        };
      }
      if (request.method === "PATCH") {
        const parsed = updateNewsletterSignupSettingsBodySchema.safeParse(
          request.body ?? {},
        );
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateNewsletterSignupSettings(
          deps.db,
          context.tenantId!,
          deps.clock,
          parsed.data,
        );
        if (!result.ok) return errorResponse(result.error);
        await auditChange(
          "school.signup_settings.updated",
          "school",
          school.value.publicId,
        );
        return { status: 200, body: result.value };
      }
    }
    if (path === "/v1/school/mails/settings") {
      if (request.method === "GET") {
        const result = await getMailingSettings(deps.db, context.tenantId!, deps.clock);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        const parsed = updateMailingSettingsBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateMailingSettings(
          deps.db,
          context.tenantId!,
          deps.clock,
          parsed.data,
        );
        if (!result.ok) return errorResponse(result.error);
        await recordAuditEvent(
          deps.db,
          {
            actorId: context.principalId,
            requestId: context.requestId,
            schoolId: context.tenantId!,
            action: "school.mailing_address.updated",
            resourceType: "school",
            resourceId: school.value.publicId,
          },
          deps.clock,
        );
        return { status: 200, body: result.value };
      }
    }

    if (request.method === "GET" && path === "/v1/school/overview") {
      const parsedRange = activityRangeSchema.safeParse(query.get("range") ?? "7d");
      if (!parsedRange.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await getSchoolOverview(
        deps.db,
        context.tenantId!,
        parsedRange.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    /** Broadcasts and sequences are SendLit's; their changes are logged here. */
    const auditSequence = (
      sequence: SendLitSequence,
      change: "created" | "started" | "paused",
    ) =>
      recordAuditEvent(
        deps.db,
        {
          actorId: context.principalId,
          requestId: context.requestId,
          schoolId: context.tenantId!,
          action: sequenceAuditAction(sequence, change, deps.clock.now()),
          resourceType: sequence.type === "broadcast" ? "broadcast" : "sequence",
          resourceId: sequence.sequenceId,
        },
        deps.clock,
      );

    if (path === "/v1/school/mails/sequences") {
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const type = query.get("type");
        if (type !== "broadcast" && type !== "sequence") {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "type must be broadcast or sequence" },
            }),
          );
        }
        const parsed = mailSequenceListQuerySchema.safeParse({
          type,
          status: query.get("status") ?? undefined,
          search: query.get("search") ?? undefined,
          page: query.get("page") ?? undefined,
          limit: query.get("limit") ?? undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listSequences(
          deps.db,
          context.tenantId!,
          deps.clock,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = createMailSequenceBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await createSequence(
          deps.db,
          context.tenantId!,
          deps.clock,
          parsed.data,
        );
        if (!result.ok) return errorResponse(result.error);
        await auditSequence(result.value, "created");
        return { status: 201, body: result.value };
      }
    }

    const sequenceStatsMatch = /^\/v1\/school\/mails\/sequences\/([^/]+)\/stats$/.exec(
      path,
    );
    if (request.method === "GET" && sequenceStatsMatch) {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const sequenceId = decodeURIComponent(sequenceStatsMatch[1]!);
      const result = await getSequenceStats(
        deps.db,
        context.tenantId!,
        deps.clock,
        sequenceId,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const sequenceSubscribersMatch =
      /^\/v1\/school\/mails\/sequences\/([^/]+)\/subscribers$/.exec(path);
    if (request.method === "GET" && sequenceSubscribersMatch) {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = mailSequenceSubscribersQuerySchema.safeParse({
        page: query.get("page") ?? undefined,
        limit: query.get("limit") ?? undefined,
      });
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await listSequenceSubscribers(
        deps.db,
        context.tenantId!,
        deps.clock,
        decodeURIComponent(sequenceSubscribersMatch[1]!),
        parsed.data,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const sequenceStartMatch = /^\/v1\/school\/mails\/sequences\/([^/]+)\/start$/.exec(
      path,
    );
    if (request.method === "POST" && sequenceStartMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const sequenceId = decodeURIComponent(sequenceStartMatch[1]!);
      const result = await startSequence(
        deps.db,
        context.tenantId!,
        deps.clock,
        sequenceId,
      );
      if (!result.ok) return errorResponse(result.error);
      await auditSequence(result.value, "started");
      return { status: 200, body: result.value };
    }

    const sequencePauseMatch = /^\/v1\/school\/mails\/sequences\/([^/]+)\/pause$/.exec(
      path,
    );
    if (request.method === "POST" && sequencePauseMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const sequenceId = decodeURIComponent(sequencePauseMatch[1]!);
      const result = await pauseSequence(
        deps.db,
        context.tenantId!,
        deps.clock,
        sequenceId,
      );
      if (!result.ok) return errorResponse(result.error);
      await auditSequence(result.value, "paused");
      return { status: 200, body: result.value };
    }

    const sequenceEmailTestMatch =
      /^\/v1\/school\/mails\/sequences\/([^/]+)\/emails\/([^/]+)\/test$/.exec(path);
    if (request.method === "POST" && sequenceEmailTestMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const body = (request.body ?? {}) as { to?: unknown };
      let to: string[] = [];
      if (body.to !== undefined) {
        if (
          !Array.isArray(body.to) ||
          body.to.length === 0 ||
          body.to.length > 5 ||
          !body.to.every((item) => typeof item === "string" && item.includes("@"))
        ) {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "Provide between 1 and 5 email addresses." },
            }),
          );
        }
        to = (body.to as string[]).map((item) => item.trim());
      } else {
        const [user] = await deps.db
          .select({ email: schema.user.email })
          .from(schema.user)
          .where(eq(schema.user.id, context.principalId))
          .limit(1);
        if (!user?.email) {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "Provide the addresses to send the test to." },
            }),
          );
        }
        to = [user.email];
      }
      const reserved = await reserveTestEmails(
        deps.db,
        {
          schoolId: context.tenantId!,
          userId: context.principalId,
          count: to.length,
        },
        deps.clock,
      );
      if (!reserved.ok) return errorResponse(reserved.error);
      const result = await sendSequenceEmailTest(
        deps.db,
        context.tenantId!,
        deps.clock,
        decodeURIComponent(sequenceEmailTestMatch[1]!),
        decodeURIComponent(sequenceEmailTestMatch[2]!),
        { to },
      );
      if (!result.ok) await reserved.release();
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const sequenceEmailItemMatch =
      /^\/v1\/school\/mails\/sequences\/([^/]+)\/emails\/([^/]+)$/.exec(path);
    if (sequenceEmailItemMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const sequenceId = decodeURIComponent(sequenceEmailItemMatch[1]!);
      const emailId = decodeURIComponent(sequenceEmailItemMatch[2]!);
      if (request.method === "PATCH") {
        const parsed = updateMailSequenceEmailBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        if (context.credential.kind === "api_key") {
          const refusal = await runningSequenceRefusal(
            deps.db,
            context.tenantId!,
            deps.clock,
            sequenceId,
          );
          if (refusal) return errorResponse(refusal);
        }
        const result = await updateSequenceEmail(
          deps.db,
          context.tenantId!,
          deps.clock,
          sequenceId,
          emailId,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        const result = await deleteSequenceEmail(
          deps.db,
          context.tenantId!,
          deps.clock,
          sequenceId,
          emailId,
        );
        return result.ok
          ? { status: 204, body: undefined }
          : errorResponse(result.error);
      }
    }

    const sequenceEmailsMatch =
      /^\/v1\/school\/mails\/sequences\/([^/]+)\/emails$/.exec(path);
    if (request.method === "POST" && sequenceEmailsMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const sequenceId = decodeURIComponent(sequenceEmailsMatch[1]!);
      const parsed = createMailSequenceEmailBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      if (context.credential.kind === "api_key") {
        const refusal = await runningSequenceRefusal(
          deps.db,
          context.tenantId!,
          deps.clock,
          sequenceId,
        );
        if (refusal) return errorResponse(refusal);
      }
      const result = await addSequenceEmail(
        deps.db,
        context.tenantId!,
        deps.clock,
        sequenceId,
        parsed.data,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }

    const sequenceMatch = /^\/v1\/school\/mails\/sequences\/([^/]+)$/.exec(path);
    if (sequenceMatch) {
      const sequenceId = decodeURIComponent(sequenceMatch[1]!);
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await getSequence(
          deps.db,
          context.tenantId!,
          deps.clock,
          sequenceId,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = updateMailSequenceBodySchema.safeParse(
          readLegacyAudience(request.body ?? {}),
        );
        if (!parsed.success) {
          const field = parsed.error.issues[0]?.path[0];
          return errorResponse(
            createPlatformError(
              "validation_failed",
              field === "filter" || field === "excludeFilter"
                ? {
                    safeDetails: {
                      reason: `${field} must be a contact filter, e.g. {"aggregator":"and","filters":[{"name":"tag","condition":"Has","value":"vip"}]}.`,
                    },
                  }
                : undefined,
            ),
          );
        }
        // A sequence without a title can't be started.
        if (parsed.data.title === "") {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "title_required" },
            }),
          );
        }
        if (context.credential.kind === "api_key") {
          const refusal = await runningSequenceRefusal(
            deps.db,
            context.tenantId!,
            deps.clock,
            sequenceId,
          );
          if (refusal) return errorResponse(refusal);
        }
        const result = await updateSequence(
          deps.db,
          context.tenantId!,
          deps.clock,
          sequenceId,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await deleteSequence(
          deps.db,
          context.tenantId!,
          deps.clock,
          sequenceId,
        );
        return result.ok
          ? { status: 204, body: undefined }
          : errorResponse(result.error);
      }
    }

    if (path === "/v1/school/mails/system-templates" && request.method === "GET") {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await listSystemTemplates(deps.db, context.tenantId!, deps.clock);
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (path === "/v1/school/mails/templates") {
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = mailTemplateListQuerySchema.safeParse({
          search: query.get("search") ?? undefined,
          limit: query.get("limit") || undefined,
        });
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await listTemplates(
          deps.db,
          context.tenantId!,
          deps.clock,
          parsed.data,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = mailTemplateBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await createTemplate(
          deps.db,
          context.tenantId!,
          deps.clock,
          parsed.data as Parameters<typeof createTemplate>[3],
        );
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
    }

    const templateDuplicateMatch =
      /^\/v1\/school\/mails\/templates\/([^/]+)\/duplicate$/.exec(path);
    if (request.method === "POST" && templateDuplicateMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const templateId = decodeURIComponent(templateDuplicateMatch[1]!);
      const result = await duplicateTemplate(
        deps.db,
        context.tenantId!,
        deps.clock,
        templateId,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }

    const templateMatch = /^\/v1\/school\/mails\/templates\/([^/]+)$/.exec(path);
    if (templateMatch) {
      const templateId = decodeURIComponent(templateMatch[1]!);
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await getTemplate(
          deps.db,
          context.tenantId!,
          deps.clock,
          templateId,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = mailTemplateBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        // Only the title (or name) and content of a template can change.
        const fixedField = (["purpose", "thumbnail"] as const).find(
          (field) => parsed.data[field] !== undefined,
        );
        if (fixedField) {
          return errorResponse(
            createPlatformError("validation_failed", {
              safeDetails: { reason: "template_field_not_editable", field: fixedField },
            }),
          );
        }
        const result = await updateTemplate(
          deps.db,
          context.tenantId!,
          deps.clock,
          templateId,
          parsed.data as Parameters<typeof updateTemplate>[4],
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await deleteTemplate(
          deps.db,
          context.tenantId!,
          deps.clock,
          templateId,
        );
        return result.ok
          ? { status: 204, body: undefined }
          : errorResponse(result.error);
      }
    }

    if (path === "/v1/events" || path.startsWith("/v1/events/")) {
      const eventResponse = await handleAdminEventRequest(
        deps,
        request,
        path,
        query,
        context,
        school.value.schoolId,
      );
      if (eventResponse) return eventResponse;
    }

    if (
      path === "/v1/community-post-drafts" ||
      path.startsWith("/v1/community-post-drafts/")
    ) {
      const draftResponse = await handleCommunityPostDraftRequest(
        deps,
        request,
        path,
        query,
        context,
        {
          schoolId: school.value.schoolId,
          schoolPublicId: school.value.publicId,
          schoolAccountId: school.value.schoolAccountId,
        },
      );
      if (draftResponse) return draftResponse;
    }

    const adminCommunityViewer = { kind: "admin" as const, context };
    const communitySchool = {
      schoolId: context.tenantId!,
      publicId: school.value.publicId,
    };
    // The member list shows bans and mutes as they are now.
    if (/^\/v1\/(communit|community-memberships)/.test(path)) {
      await liftExpiredCommunityBans(deps.db, { schoolId: context.tenantId! }, deps.clock);
    }
    if (request.method === "GET" && path === "/v1/spaces") {
      const result = await listAdminSpaces(deps.db, context, school.value.schoolId);
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/spaces") {
      const parsed = createSpaceBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await createSpace(
        deps.db,
        context,
        school.value.schoolId,
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/spaces/reports") {
      const parsed = communityStatusQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        status: query.get("status") ?? undefined,
        spaceId: query.get("spaceId") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listSpaceReports(
        deps.db,
        context,
        communitySchool,
        parsed.data,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PUT" && path === "/v1/spaces/order") {
      const parsed = orderSpacesBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await orderSpaces(
        deps.db,
        context,
        school.value.schoolId,
        parsed.data.spaceIds,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const spacePostsMatch = /^\/v1\/spaces\/([^/]+)\/posts$/.exec(path);
    if (request.method === "POST" && spacePostsMatch) {
      const parsed = createSpacePostBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await createSpacePost(
        deps.db,
        context,
        {
          schoolId: school.value.schoolId,
          schoolPublicId: school.value.publicId,
          schoolAccountId: school.value.schoolAccountId,
        },
        decodeURIComponent(spacePostsMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const spaceMatch = /^\/v1\/spaces\/([^/]+)$/.exec(path);
    if (spaceMatch) {
      const spaceId = decodeURIComponent(spaceMatch[1]!);
      if (request.method === "GET") {
        const result = await getAdminSpace(
          deps.db,
          context,
          school.value.schoolId,
          spaceId,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        const parsed = updateSpaceBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await updateSpace(
          deps.db,
          context,
          school.value.schoolId,
          spaceId,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        const parsed = deleteSpaceBodySchema.safeParse(request.body ?? {});
        if (!parsed.success)
          return errorResponse(createPlatformError("validation_failed"));
        const result = await deleteSpace(
          deps.db,
          context,
          school.value.schoolId,
          spaceId,
          parsed.data.destinationSpaceId,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }
    if (request.method === "GET" && path === "/v1/community") {
      const community = await deps.db
        .select({ publicId: schema.communities.publicId })
        .from(schema.communities)
        // A school keeps its deleted communities, and a moved school its old
        // ones; the school's community is the one that isn't deleted.
        .where(
          and(
            eq(schema.communities.schoolId, school.value.schoolId),
            isNull(schema.communities.deletedAt),
          ),
        )
        .limit(1);
      if (!community[0]) return errorResponse(createPlatformError("not_found"));
      const result = await getCommunity(
        deps.db,
        communitySchool,
        community[0].publicId,
        adminCommunityViewer,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityMatch = /^\/v1\/communities\/([^/]+)$/.exec(path);
    if (request.method === "GET" && communityMatch) {
      const result = await getCommunity(
        deps.db,
        communitySchool,
        decodeURIComponent(communityMatch[1]!),
        adminCommunityViewer,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && communityMatch) {
      const parsed = updateCommunityBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateCommunity(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(communityMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "DELETE" && communityMatch) {
      const result = await deleteCommunity(
        deps.db,
        context,
        decodeURIComponent(communityMatch[1]!),
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityDirectoryMatch = /^\/v1\/communities\/([^/]+)\/directory$/.exec(path);
    if (request.method === "GET" && communityDirectoryMatch) {
      const result = await getCommunityDirectorySettings(
        deps.db,
        context,
        decodeURIComponent(communityDirectoryMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && communityDirectoryMatch) {
      const parsed = updateCommunityDirectorySettingsBodySchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateCommunityDirectorySettings(
        deps.db,
        context,
        decodeURIComponent(communityDirectoryMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityAnalyticsMatch = /^\/v1\/communities\/([^/]+)\/analytics$/.exec(path);
    if (request.method === "GET" && communityAnalyticsMatch) {
      const parsed = communityAnalyticsQuerySchema.safeParse({
        range: query.get("range") ?? undefined,
        planId: query.get("planId") || undefined,
      });
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await getCommunityAnalytics(
        deps.db,
        context,
        decodeURIComponent(communityAnalyticsMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityMessagingMatch = /^\/v1\/communities\/([^/]+)\/messaging$/.exec(path);
    if (request.method === "GET" && communityMessagingMatch) {
      const result = await getCommunityMessagingSettings(
        deps.db,
        context,
        decodeURIComponent(communityMessagingMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && communityMessagingMatch) {
      const parsed = updateCommunityMessagingSettingsBodySchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateCommunityMessagingSettings(
        deps.db,
        context,
        decodeURIComponent(communityMessagingMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityGamificationMatch =
      /^\/v1\/communities\/([^/]+)\/gamification$/.exec(path);
    if (request.method === "GET" && communityGamificationMatch) {
      const result = await getCommunityGamificationSettings(
        deps.db,
        context,
        decodeURIComponent(communityGamificationMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && communityGamificationMatch) {
      const parsed = updateCommunityGamificationSettingsBodySchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateCommunityGamificationSettings(
        deps.db,
        context,
        decodeURIComponent(communityGamificationMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityLeaderboardMatch =
      /^\/v1\/communities\/([^/]+)\/leaderboard$/.exec(path);
    if (request.method === "GET" && communityLeaderboardMatch) {
      const parsed = communityLeaderboardQuerySchema.safeParse({
        period: query.get("period") ?? undefined,
        limit: query.get("limit") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await getCommunityLeaderboard(
        deps.db,
        context,
        decodeURIComponent(communityLeaderboardMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityChallengesMatch =
      /^\/v1\/communities\/([^/]+)\/challenges$/.exec(path);
    if (request.method === "GET" && communityChallengesMatch) {
      const result = await listCommunityChallenges(
        deps.db,
        context,
        decodeURIComponent(communityChallengesMatch[1]!),
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && communityChallengesMatch) {
      const parsed = createCommunityChallengeBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await createCommunityChallenge(
        deps.db,
        context,
        decodeURIComponent(communityChallengesMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const communityChallengeMatch =
      /^\/v1\/communities\/([^/]+)\/challenges\/([^/]+)$/.exec(path);
    if (request.method === "PATCH" && communityChallengeMatch) {
      const parsed = updateCommunityChallengeBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateCommunityChallenge(
        deps.db,
        context,
        decodeURIComponent(communityChallengeMatch[1]!),
        decodeURIComponent(communityChallengeMatch[2]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "DELETE" && communityChallengeMatch) {
      const result = await deleteCommunityChallenge(
        deps.db,
        context,
        decodeURIComponent(communityChallengeMatch[1]!),
        decodeURIComponent(communityChallengeMatch[2]!),
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityWelcomeMatch = /^\/v1\/communities\/([^/]+)\/welcome$/.exec(path);
    if (request.method === "GET" && communityWelcomeMatch) {
      const result = await getCommunityWelcomeSettings(
        deps.db,
        context,
        decodeURIComponent(communityWelcomeMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && communityWelcomeMatch) {
      const parsed = updateCommunityWelcomeSettingsBodySchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateCommunityWelcomeSettings(
        deps.db,
        context,
        decodeURIComponent(communityWelcomeMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityMembersMatch = /^\/v1\/communities\/([^/]+)\/members$/.exec(path);
    if (request.method === "POST" && communityMembersMatch) {
      const parsed = inviteCommunityMemberBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const limited = await inviteLimitCheck(deps, context.tenantId!, "community");
      if (limited) return errorResponse(limited);
      const result = await inviteCommunityMember(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(communityMembersMatch[1]!),
        parsed.data,
        deps.clock,
      );
      if (result.ok) await inviteSent(deps, context, "community");
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && communityMembersMatch) {
      const parsed = communityMembershipListQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        status: query.get("status") ?? undefined,
        search: query.get("search") ?? undefined,
        trialing: query.get("trialing") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listMemberships(
        deps.db,
        context,
        decodeURIComponent(communityMembersMatch[1]!),
        { ...parsed.data, trialing: parsed.data.trialing === "true" },
        deps.clock.now(),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityMembersExportMatch =
      /^\/v1\/communities\/([^/]+)\/members\/export$/.exec(path);
    if (request.method === "GET" && communityMembersExportMatch) {
      const parsed = communityMembersExportQuerySchema.safeParse({
        status: query.get("status") ?? undefined,
        search: query.get("search") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await exportCommunityMembers(
        deps.db,
        context,
        decodeURIComponent(communityMembersExportMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityMembersBulkMatch = /^\/v1\/communities\/([^/]+)\/members\/bulk$/.exec(
      path,
    );
    if (request.method === "POST" && communityMembersBulkMatch) {
      const parsed = bulkUpdateCommunityMembersBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await bulkUpdateCommunityMembers(
        deps.db,
        context,
        decodeURIComponent(communityMembersBulkMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityMembershipMatch = /^\/v1\/community-memberships\/([^/]+)$/.exec(
      path,
    );
    if (request.method === "PATCH" && communityMembershipMatch) {
      const parsed = updateCommunityMembershipBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateMembership(
        deps.db,
        context,
        decodeURIComponent(communityMembershipMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityModerationMatch =
      /^\/v1\/community-memberships\/([^/]+)\/(ban|unban|mute|unmute|remove-content|moderation)$/.exec(
        path,
      );
    if (communityModerationMatch) {
      const membershipId = decodeURIComponent(communityModerationMatch[1]!);
      const verb = communityModerationMatch[2]!;
      if (request.method === "GET" && verb === "moderation") {
        const result = await listCommunityMemberModeration(deps.db, context, membershipId);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST" && verb !== "moderation") {
        let input: CommunityModerationInput;
        if (verb === "ban" || verb === "mute") {
          const parsed = (
            verb === "ban" ? banCommunityMemberBodySchema : muteCommunityMemberBodySchema
          ).safeParse(request.body ?? {});
          if (!parsed.success)
            return errorResponse(createPlatformError("validation_failed"));
          input = { action: verb, ...parsed.data };
        } else {
          const parsed = communityModerationReasonBodySchema.safeParse(request.body ?? {});
          if (!parsed.success)
            return errorResponse(createPlatformError("validation_failed"));
          input = {
            action: verb === "remove-content" ? "remove_content" : (verb as "unban" | "unmute"),
            reason: parsed.data.reason,
          };
        }
        const result = await moderateCommunityMembership(
          deps.db,
          context,
          membershipId,
          input,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }
    const communityPostsMatch = /^\/v1\/communities\/([^/]+)\/posts$/.exec(path);
    if (communityPostsMatch && request.method === "GET") {
      const parsed = communityPostListQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        spaceId: query.get("spaceId") ?? undefined,
        search: query.get("search") ?? undefined,
        authorId: query.get("authorId") ?? undefined,
        sort: query.get("sort") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listPosts(
        deps.db,
        adminCommunityViewer,
        communitySchool,
        decodeURIComponent(communityPostsMatch[1]!),
        parsed.data,
        deps.clock.now(),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityPostMatch = /^\/v1\/community-posts\/([^/]+)$/.exec(path);
    if (communityPostMatch && request.method === "PATCH") {
      const parsed = updateCommunityPostBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updatePost(
        deps.db,
        adminCommunityViewer,
        communitySchool,
        decodeURIComponent(communityPostMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (communityPostMatch && request.method === "DELETE") {
      const result = await deletePost(
        deps.db,
        adminCommunityViewer,
        context.tenantId!,
        decodeURIComponent(communityPostMatch[1]!),
        deps.clock,
      );
      if (result.ok) {
        await auditChange("community_post.deleted", "community_post", result.value.id);
      }
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityPostCommentsMatch =
      /^\/v1\/community-posts\/([^/]+)\/comments$/.exec(path);
    if (communityPostCommentsMatch && request.method === "GET") {
      const parsed = communityCommentListQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        before: query.get("before") ?? undefined,
        commentId: query.get("commentId") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listComments(
        deps.db,
        adminCommunityViewer,
        communitySchool,
        decodeURIComponent(communityPostCommentsMatch[1]!),
        parsed.data,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityCommentMatch = /^\/v1\/community-comments\/([^/]+)$/.exec(path);
    if (communityCommentMatch && request.method === "PATCH") {
      const parsed = updateCommunityCommentBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateComment(
        deps.db,
        adminCommunityViewer,
        context.tenantId!,
        decodeURIComponent(communityCommentMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (communityCommentMatch && request.method === "DELETE") {
      const result = await deleteComment(
        deps.db,
        adminCommunityViewer,
        context.tenantId!,
        decodeURIComponent(communityCommentMatch[1]!),
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const productReportsMatch = /^\/v1\/products\/([^/]+)\/discussion-reports$/.exec(
      path,
    );
    if (productReportsMatch && request.method === "GET") {
      const parsed = communityStatusQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        status: query.get("status") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listProductDiscussionReports(
        deps.db,
        context,
        communitySchool,
        decodeURIComponent(productReportsMatch[1]!),
        parsed.data,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityReportsMatch = /^\/v1\/communities\/([^/]+)\/reports$/.exec(path);
    if (communityReportsMatch && request.method === "GET") {
      const parsed = communityStatusQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        status: query.get("status") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listReports(
        deps.db,
        context,
        communitySchool,
        decodeURIComponent(communityReportsMatch[1]!),
        parsed.data,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityReportMatch = /^\/v1\/community-reports\/([^/]+)$/.exec(path);
    if (request.method === "PATCH" && communityReportMatch) {
      const parsed = updateCommunityReportBodySchema.safeParse(request.body ?? {});
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await updateReport(
        deps.db,
        context,
        context.tenantId!,
        decodeURIComponent(communityReportMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const communityPlansMatch = /^\/v1\/communities\/([^/]+)\/plans$/.exec(path);
    if (communityPlansMatch && request.method === "GET") {
      const result = await listCommunityPlans(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(communityPlansMatch[1]!),
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    if (communityPlansMatch && request.method === "POST") {
      const parsed = createCommunityPaymentPlanBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createCommunityPlan(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(communityPlansMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const communityPlanMatch = /^\/v1\/community-plans\/([^/]+)$/.exec(path);
    if (request.method === "PATCH" && communityPlanMatch) {
      const parsed = updateCommunityPaymentPlanBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateCommunityPlan(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(communityPlanMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityPlanOrderBumpMatch = /^\/v1\/community-plans\/([^/]+)\/order-bump$/.exec(path);
    if (communityPlanOrderBumpMatch && (request.method === "PUT" || request.method === "DELETE")) {
      const planPublicId = decodeURIComponent(communityPlanOrderBumpMatch[1]!);
      if (request.method === "DELETE") {
        const result = await removePlanOrderBump(
          deps.db,
          context,
          { entity: "community", planPublicId },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const parsed = setPlanOrderBumpBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await setPlanOrderBump(
        deps.db,
        context,
        { entity: "community", planPublicId, body: parsed.data },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const communityPlanActionMatch =
      /^\/v1\/community-plans\/([^/]+)\/(default|archive)$/.exec(path);
    if (request.method === "POST" && communityPlanActionMatch) {
      const planId = decodeURIComponent(communityPlanActionMatch[1]!);
      const result =
        communityPlanActionMatch[2] === "default"
          ? await setDefaultCommunityPlan(
              deps.db,
              context,
              school.value.publicId,
              planId,
              deps.clock,
            )
          : await archiveCommunityPlan(
              deps.db,
              context,
              school.value.publicId,
              planId,
              deps.clock,
            );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (request.method === "POST" && path === "/v1/contacts") {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = createContactBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createContact(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        parsed.data,
        deps.clock,
        { config: deps.sendLit },
      );
      return result.ok
        ? {
            status: result.value.created ? 201 : 200,
            body: result.value.contact,
          }
        : errorResponse(result.error);
    }

    if (request.method === "POST" && path === "/v1/contacts/import") {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = importContactsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await importContacts(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (request.method === "GET" && path === "/v1/contacts") {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = listContactsQuerySchema.safeParse({
        q: query.get("q") ?? undefined,
        segmentId: query.get("segmentId") ?? undefined,
        filter: query.get("filter") ?? undefined,
        page: query.get("page") ?? undefined,
        rowsPerPage: query.get("rowsPerPage") ?? undefined,
      });
      if (!parsed.success || !contactPageIsValid(parsed.data)) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await listContacts(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (request.method === "POST" && path === "/v1/contacts/filter-preview") {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = filterPreviewBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await filterPreviewContacts(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        parsed.data.filter,
        deps.clock,
        { excludeFilter: parsed.data.excludeFilter },
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactMarketingMatch = /^\/v1\/contacts\/([^/]+)\/marketing$/.exec(path);
    if (request.method === "PATCH" && contactMarketingMatch) {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const contactId = decodeURIComponent(contactMarketingMatch[1]!);
      const parsed = updateContactMarketingBodySchema.safeParse(request.body ?? {});
      if (!parsed.success || !contactTagsAreValid(parsed.data.tags)) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateContactMarketing(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        contactId,
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactConsentMatch = /^\/v1\/contacts\/([^/]+)\/consent$/.exec(path);
    if (request.method === "GET" && contactConsentMatch) {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await listContactConsent(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        decodeURIComponent(contactConsentMatch[1]!),
        { config: deps.sendLit },
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactCookieConsentMatch = /^\/v1\/contacts\/([^/]+)\/cookie-consents$/.exec(
      path,
    );
    if (request.method === "GET" && contactCookieConsentMatch) {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await listContactCookieConsents(deps.db, {
        schoolId: context.tenantId!,
        contactId: decodeURIComponent(contactCookieConsentMatch[1]!),
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactExportMatch = /^\/v1\/contacts\/([^/]+)\/data-export$/.exec(path);
    if (request.method === "POST" && contactExportMatch) {
      if (!context.permissions.has("contacts:export")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = exportContactDataBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await exportContactData(
        deps.db,
        {
          schoolId: context.tenantId,
          principalId: context.principalId,
          requestId: context.requestId,
        },
        decodeURIComponent(contactExportMatch[1]!),
        parsed.data,
        deps.clock,
        { config: deps.sendLit },
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactMatch = /^\/v1\/contacts\/([^/]+)$/.exec(path);
    if (contactMatch) {
      const contactId = decodeURIComponent(contactMatch[1]!);
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await getContact(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          contactId,
          { config: deps.sendLit },
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = updateContactBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateContact(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
            isOwner: school.value.isOwner,
          },
          contactId,
          parsed.data,
          deps.clock,
          { config: deps.sendLit },
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        if (!context.permissions.has("contacts:delete")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await deleteContact(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
            isOwner: school.value.isOwner,
          },
          contactId,
          deps.clock,
          deps.paymentProvider,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }

    if (path === "/v1/contact-segments") {
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await listContactSegments(deps.db, {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        });
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "POST") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = createContactSegmentBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await createContactSegment(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          parsed.data,
        );
        if (result.ok) await auditChange("segment.created", "segment", result.value.id);
        return result.ok
          ? { status: 201, body: result.value }
          : errorResponse(result.error);
      }
    }

    const segmentMembersMatch = /^\/v1\/contact-segments\/([^/]+)\/members$/.exec(path);
    if (request.method === "GET" && segmentMembersMatch) {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const segmentId = decodeURIComponent(segmentMembersMatch[1]!);
      const page = query.get("page") ? Number(query.get("page")) : 1;
      const rowsPerPage = query.get("rowsPerPage")
        ? Number(query.get("rowsPerPage"))
        : 20;
      if (!contactPageIsValid({ page, rowsPerPage })) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await getContactSegmentMembers(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        segmentId,
        { page, rowsPerPage },
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactSegmentMatch = /^\/v1\/contact-segments\/([^/]+)$/.exec(path);
    if (contactSegmentMatch) {
      const segmentId = decodeURIComponent(contactSegmentMatch[1]!);
      if (request.method === "GET") {
        if (!context.permissions.has("contacts:read")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await getContactSegment(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          segmentId,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = updateContactSegmentBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateContactSegment(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          segmentId,
          parsed.data,
        );
        if (result.ok) await auditChange("segment.updated", "segment", segmentId);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await deleteContactSegment(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          segmentId,
        );
        if (result.ok) await auditChange("segment.deleted", "segment", segmentId);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }

    if (path === "/v1/contact-tags" && request.method === "GET") {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await listContactTags(deps.db, {
        schoolId: context.tenantId,
        publicSchoolId: school.value.publicId,
        principalId: context.principalId,
        requestId: context.requestId,
        permissions: context.permissions,
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactTagReferencesMatch = /^\/v1\/contact-tags\/([^/]+)\/references$/.exec(
      path,
    );
    if (request.method === "GET" && contactTagReferencesMatch) {
      if (!context.permissions.has("contacts:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await getContactTagReferences(
        deps.db,
        {
          schoolId: context.tenantId,
          publicSchoolId: school.value.publicId,
          principalId: context.principalId,
          requestId: context.requestId,
          permissions: context.permissions,
        },
        decodeURIComponent(contactTagReferencesMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const contactTagMatch = /^\/v1\/contact-tags\/([^/]+)$/.exec(path);
    if (contactTagMatch) {
      const tag = decodeURIComponent(contactTagMatch[1]!);
      if (request.method === "PATCH") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const parsed = renameContactTagBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await renameContactTag(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          tag,
          parsed.data,
        );
        if (result.ok) await auditChange("tag.renamed", "tag", tag);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        if (!context.permissions.has("contacts:write")) {
          return errorResponse(createPlatformError("forbidden"));
        }
        const result = await deleteContactTag(
          deps.db,
          {
            schoolId: context.tenantId,
            publicSchoolId: school.value.publicId,
            principalId: context.principalId,
            requestId: context.requestId,
            permissions: context.permissions,
          },
          tag,
        );
        if (result.ok) await auditChange("tag.deleted", "tag", tag);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }

    if (path === "/v1/coupons" && request.method === "GET") {
      const result = await listCoupons(deps.db, context, deps.clock);
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    if (path === "/v1/coupons" && request.method === "POST") {
      const parsed = createCouponBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createCoupon(deps.db, context, parsed.data, deps.clock);
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const couponMatch = /^\/v1\/coupons\/([^/]+)$/.exec(path);
    if (couponMatch) {
      const couponId = decodeURIComponent(couponMatch[1]!);
      if (request.method === "GET") {
        const result = await getCoupon(deps.db, context, couponId, deps.clock);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "PATCH") {
        const parsed = updateCouponBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        const result = await updateCoupon(
          deps.db,
          context,
          couponId,
          parsed.data,
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      if (request.method === "DELETE") {
        const result = await deleteCoupon(deps.db, context, couponId, deps.clock);
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
    }

    const plansMatch = /^\/v1\/products\/([^/]+)\/plans$/.exec(path);
    if (plansMatch && request.method === "GET") {
      const result = await listPlans(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(plansMatch[1]!),
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    if (plansMatch && request.method === "POST") {
      const parsed = createStorefrontPlanBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createPlan(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(plansMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const planMatch = /^\/v1\/plans\/([^/]+)$/.exec(path);
    if (request.method === "PATCH" && planMatch) {
      const parsed = updateStorefrontPlanBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updatePlan(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(planMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const planOrderBumpMatch = /^\/v1\/plans\/([^/]+)\/order-bump$/.exec(path);
    if (planOrderBumpMatch && (request.method === "PUT" || request.method === "DELETE")) {
      const planPublicId = decodeURIComponent(planOrderBumpMatch[1]!);
      if (request.method === "DELETE") {
        const result = await removePlanOrderBump(
          deps.db,
          context,
          { entity: "product", planPublicId },
          deps.clock,
        );
        return result.ok
          ? { status: 200, body: result.value }
          : errorResponse(result.error);
      }
      const parsed = setPlanOrderBumpBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await setPlanOrderBump(
        deps.db,
        context,
        { entity: "product", planPublicId, body: parsed.data },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const planActionMatch = /^\/v1\/plans\/([^/]+)\/(default|archive)$/.exec(path);
    if (request.method === "POST" && planActionMatch) {
      const planId = decodeURIComponent(planActionMatch[1]!);
      const result =
        planActionMatch[2] === "default"
          ? await setDefaultPlan(
              deps.db,
              context,
              school.value.publicId,
              planId,
              deps.clock,
            )
          : await archivePlan(
              deps.db,
              context,
              school.value.publicId,
              planId,
              deps.clock,
            );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (request.method === "GET" && path === "/v1/certificate-templates") {
      const result = await listCertificateTemplates(
        deps.db,
        context,
        school.value.publicId,
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/certificate-templates") {
      const parsed = createCertificateTemplateBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createCertificateTemplate(
        deps.db,
        context,
        school.value.publicId,
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const certificateTemplateMatch = /^\/v1\/certificate-templates\/([^/]+)$/.exec(
      path,
    );
    if (request.method === "PATCH" && certificateTemplateMatch) {
      const parsed = updateCertificateTemplateBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateCertificateTemplate(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(certificateTemplateMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const productCertificateTemplateMatch =
      /^\/v1\/products\/([^/]+)\/certificate-template$/.exec(path);
    if (request.method === "GET" && productCertificateTemplateMatch) {
      const result = await getProductCertificateTemplate(
        deps.db,
        context,
        decodeURIComponent(productCertificateTemplateMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PUT" && productCertificateTemplateMatch) {
      const parsed = upsertProductCertificateTemplateBodySchema.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await upsertProductCertificateTemplate(
        deps.db,
        context,
        decodeURIComponent(productCertificateTemplateMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const previewCreateMatch = /^\/v1\/products\/([^/]+)\/preview$/.exec(path);
    if (request.method === "POST" && previewCreateMatch) {
      const parsed = createPreviewGrantBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createPreviewGrant(
        deps.db,
        context,
        decodeURIComponent(previewCreateMatch[1]!),
        deps.clock,
        parsed.data.ttlSeconds,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }

    const sectionsMatch = /^\/v1\/products\/([^/]+)\/sections$/.exec(path);
    if (request.method === "GET" && sectionsMatch) {
      const result = await listSections(
        deps.db,
        context,
        decodeURIComponent(sectionsMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && sectionsMatch) {
      const parsed = createSectionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createSection(
        deps.db,
        context,
        decodeURIComponent(sectionsMatch[1]!),
        {
          ...parsed.data,
          dripAt:
            parsed.data.dripAt === undefined
              ? undefined
              : parsed.data.dripAt === null
                ? null
                : new Date(parsed.data.dripAt),
        },
        deps.clock,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const reorderSectionsMatch = /^\/v1\/products\/([^/]+)\/sections\/reorder$/.exec(
      path,
    );
    if (request.method === "POST" && reorderSectionsMatch) {
      const parsed = reorderSectionsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await reorderSections(
        deps.db,
        context,
        decodeURIComponent(reorderSectionsMatch[1]!),
        parsed.data.sectionIds,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    const reorderLessonsMatch = /^\/v1\/products\/([^/]+)\/lessons\/reorder$/.exec(
      path,
    );
    if (request.method === "POST" && reorderLessonsMatch) {
      const parsed = reorderLessonsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await reorderLessons(
        deps.db,
        context,
        decodeURIComponent(reorderLessonsMatch[1]!),
        parsed.data.lessonIds,
        parsed.data.sectionAssignments,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    const sectionMatch = /^\/v1\/sections\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && sectionMatch) {
      const result = await deleteSection(
        deps.db,
        context,
        decodeURIComponent(sectionMatch[1]!),
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && sectionMatch) {
      const parsed = updateSectionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateSection(
        deps.db,
        context,
        decodeURIComponent(sectionMatch[1]!),
        {
          ...parsed.data,
          dripAt:
            parsed.data.dripAt === undefined
              ? undefined
              : parsed.data.dripAt === null
                ? null
                : new Date(parsed.data.dripAt),
        },
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    if (request.method === "POST" && path === "/v1/media/upload-authorizations") {
      const parsed = authorizeMediaUploadBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await authorizeMediaUpload(
        context,
        deps.mediaLit,
        storageGate(storageDeps(deps)),
        deps.clock,
        parsed.data,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/media") {
      const parsed = finalizeMediaUploadBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await finalizeMediaUpload(
        deps.db,
        context,
        school.value.publicId,
        deps.mediaLit,
        storageGate(storageDeps(deps)),
        deps.clock,
        parsed.data,
      );
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/media") {
      const limitValue = query.get("limit");
      const limit = limitValue === null ? 25 : Number(limitValue);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const category = mediaCategorySchema.safeParse(
        query.get("category") ?? "library",
      );
      if (!category.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const accessPolicy = mediaAccessPolicySchema.optional().safeParse(
        query.get("accessPolicy") ?? undefined,
      );
      if (!accessPolicy.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await listMedia(deps.db, context, school.value.publicId, {
        search: query.get("search") ?? undefined,
        cursor: query.get("cursor") ?? undefined,
        limit,
        category: category.data,
        accessPolicy: accessPolicy.data,
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/media/unsplash") {
      const parsed = searchUnsplashQuerySchema.safeParse({
        q: query.get("q") ?? undefined,
      });
      if (!parsed.success || !context.permissions.has("media:read")) {
        return errorResponse(
          createPlatformError(parsed.success ? "forbidden" : "validation_failed"),
        );
      }
      try {
        return { status: 200, body: await deps.unsplash.search(parsed.data.q) };
      } catch {
        return {
          status: 502,
          body: { code: "internal_error", message: "Unable to search Unsplash." },
        };
      }
    }
    const mediaReferencesMatch = /^\/v1\/media\/([^/]+)\/references$/.exec(path);
    if (request.method === "GET" && mediaReferencesMatch) {
      const result = await listMediaReferences(
        deps.db,
        context,
        decodeURIComponent(mediaReferencesMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: { items: result.value } }
        : errorResponse(result.error);
    }
    const mediaMatch = /^\/v1\/media\/([^/]+)$/.exec(path);
    if (request.method === "GET" && mediaMatch) {
      const result = await getMedia(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(mediaMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && mediaMatch) {
      const parsed = updateMediaBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateMedia(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(mediaMatch[1]!),
        parsed.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "DELETE" && mediaMatch) {
      const result = await deleteMedia(
        deps.db,
        context,
        deps.mediaLit,
        decodeURIComponent(mediaMatch[1]!),
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }

    const ssoResponse = await handleSsoAdminRequest(deps, request, path, school.value, {
      actorId: context.principalId,
      requestId: context.requestId,
    });
    if (ssoResponse) return ssoResponse;

    if (request.method === "GET" && path === "/v1/school/hosts") {
      if (!context.permissions.has("school:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      return {
        status: 200,
        body: {
          items: await listSchoolHosts(deps.db, context.tenantId!),
          platformDomain: process.env.PLATFORM_SITE_DOMAIN ?? "courselit.app",
        },
      };
    }

    if (request.method === "POST" && path === "/v1/school/hosts") {
      if (!context.permissions.has("school:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = createSchoolHostBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createSchoolCustomHost(
        deps.db,
        {
          schoolId: context.tenantId!,
          actorId: context.principalId,
          hostname: parsed.data.hostname,
          requestId: context.requestId,
        },
        deps.clock,
      );
      if (result.ok) {
        trackProductEvent({
          event: ProductEvent.CUSTOM_DOMAIN_ADDED,
          userId: context.principalId,
          schoolId: school.value.publicId,
        });
      }
      return result.ok
        ? { status: 201, body: result.value }
        : errorResponse(result.error);
    }
    const verifyHostMatch = /^\/v1\/school\/hosts\/([^/]+)\/verify$/.exec(path);
    if (request.method === "POST" && verifyHostMatch) {
      if (!context.permissions.has("school:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      if (!verifySchoolHostBodySchema.safeParse(request.body ?? {}).success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await verifySchoolCustomHost(
        deps.db,
        {
          schoolId: context.tenantId!,
          actorId: context.principalId,
          hostname: decodeURIComponent(verifyHostMatch[1]!),
          requestId: context.requestId,
        },
        deps.clock,
        { resolver: deps.dnsResolver },
      );
      if (result.ok && result.value.verificationStatus === "verified") {
        trackProductEvent({
          event: ProductEvent.CUSTOM_DOMAIN_VERIFIED,
          userId: context.principalId,
          schoolId: school.value.publicId,
        });
      }
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const deleteHostMatch = /^\/v1\/school\/hosts\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && deleteHostMatch) {
      if (!context.permissions.has("school:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await deleteSchoolCustomHost(
        deps.db,
        {
          schoolId: context.tenantId!,
          actorId: context.principalId,
          hostname: decodeURIComponent(deleteHostMatch[1]!),
          requestId: context.requestId,
        },
        deps.clock,
      );
      if (result.ok) {
        trackProductEvent({
          event: ProductEvent.CUSTOM_DOMAIN_REMOVED,
          userId: context.principalId,
          schoolId: school.value.publicId,
        });
      }
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }

    // API keys belong to the school and are managed by its owner only.
    if (request.method === "POST" && path === "/v1/api-keys") {
      if (!school.value.isOwner) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const parsed = contract.createApiKey.body.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const now = deps.clock.now();
      const expiresAt = parsed.data.expiresAt
        ? new Date(parsed.data.expiresAt)
        : undefined;
      if (
        expiresAt &&
        (expiresAt.getTime() <= now.getTime() ||
          expiresAt.getTime() > now.getTime() + MAX_API_KEY_LIFETIME_MS)
      ) {
        return errorResponse(
          createPlatformError("validation_failed", {
            safeDetails: { reason: "api_key_expiry_out_of_range" },
          }),
        );
      }
      const requested = normalizeCourseLitPermissions(parsed.data.permissions);
      const created = await createApiKeyRecord({
        db: deps.db,
        schoolId: context.tenantId!,
        userId: context.principalId,
        membershipId: school.value.staffMembershipId,
        schoolAccountId: school.value.schoolAccountId,
        name: parsed.data.name,
        permissions: requested,
        pepper: deps.apiKeyPepper,
        clock: deps.clock,
        expiresAt,
        requestId: context.requestId,
      });
      if (!created.ok) return errorResponse(created.error);
      const creator = await deps.db
        .select({
          name: schema.schoolAccounts.displayName,
          email: schema.schoolAccounts.email,
        })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.id, school.value.schoolAccountId))
        .limit(1);
      return {
        status: 201,
        body: {
          id: created.value.publicId,
          name: parsed.data.name,
          prefix: apiKeyDisplayPrefix(created.value.publicId),
          permissions: requested,
          createdBy: creator[0] ?? null,
          createdAt: created.value.createdAt.toISOString(),
          lastUsedAt: null,
          expiresAt: expiresAt?.toISOString() ?? null,
          expired: false,
          key: created.value.raw,
        },
      };
    }
    if (request.method === "GET" && path === "/v1/api-keys") {
      if (!school.value.isOwner) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const keys = await listApiKeyRecords(deps.db, context.tenantId!);
      const now = deps.clock.now();
      return {
        status: 200,
        body: {
          items: keys.map((key) => ({
            id: key.publicId,
            name: key.name,
            prefix: apiKeyDisplayPrefix(key.publicId),
            permissions: normalizeCourseLitPermissions(key.permissions),
            createdBy:
              key.createdByEmail !== null
                ? { name: key.createdByName ?? "", email: key.createdByEmail }
                : null,
            createdAt: key.createdAt.toISOString(),
            lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
            expiresAt: key.expiresAt?.toISOString() ?? null,
            expired: isApiKeyExpired(key.expiresAt, now),
          })),
        },
      };
    }
    const revokeMatch = /^\/v1\/api-keys\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && revokeMatch) {
      if (!school.value.isOwner) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const revoked = await revokeApiKey(
        deps.db,
        decodeURIComponent(revokeMatch[1]!),
        context.tenantId!,
        deps.clock,
        { actorId: context.principalId, requestId: context.requestId },
      );
      return revoked
        ? { status: 204, body: undefined }
        : errorResponse(createPlatformError("not_found"));
    }
    if (request.method === "GET" && path === "/v1/school/team") {
      const result = await listSchoolTeam(deps.db, context);
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    const teamMemberMatch = /^\/v1\/school\/team\/members\/([^/]+)$/.exec(path);
    if (request.method === "PATCH" && teamMemberMatch) {
      const input = request.body as
        | { permissions?: unknown; presetId?: unknown; expectedVersion?: unknown }
        | undefined;
      const permissions = input?.permissions;
      if (
        !Array.isArray(permissions) ||
        !permissions.every(
          (value): value is CourseLitPermission =>
            typeof value === "string" &&
            (COURSELIT_PERMISSIONS as readonly string[]).includes(value),
        )
      ) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateSchoolTeamMember(
        deps.db,
        context,
        decodeURIComponent(teamMemberMatch[1]!),
        permissions,
        deps.clock,
        typeof input?.expectedVersion === "number" ? input.expectedVersion : undefined,
        typeof input?.presetId === "string" ? input.presetId : null,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "DELETE" && teamMemberMatch) {
      const result = await removeSchoolTeamMember(
        deps.db,
        context,
        decodeURIComponent(teamMemberMatch[1]!),
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/school/team/leave") {
      const result = await leaveSchoolTeam(deps.db, context, deps.clock);
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if (request.method === "POST" && path === "/v1/school/team/transfer-ownership") {
      const input = request.body as
        | {
            targetMembershipId?: unknown;
            targetMemberId?: unknown;
            postTransferPermissions?: unknown;
          }
        | undefined;
      const targetId = input?.targetMemberId ?? input?.targetMembershipId;
      if (typeof targetId !== "string") {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const postPerms = Array.isArray(input?.postTransferPermissions)
        ? (input.postTransferPermissions as CourseLitPermission[])
        : [];
      const result = await transferSchoolOwnership(
        deps.db,
        context,
        targetId,
        deps.clock,
        postPerms,
      );
      return result.ok
        ? { status: 200, body: { ok: true } }
        : errorResponse(result.error);
    }
    /** Emails a team invitation's link; delivery problems don't fail the request. */
    const emailTeamInvitation = async (invitation: {
      id: string;
      token: string;
      email: string;
      expiresAt: Date;
    }) => {
      const acceptUrl = new URL(
        `/team-invitations/${encodeURIComponent(invitation.id)}`,
        deps.auth.webOrigin,
      );
      acceptUrl.hash = `token=${encodeURIComponent(invitation.token)}`;
      const [schoolRow] = await deps.db
        .select({ name: schema.schools.name, timeZone: schema.schools.timeZone })
        .from(schema.schools)
        .where(eq(schema.schools.id, context.tenantId!))
        .limit(1);
      const [inviterRow] = await deps.db
        .select({ name: schema.user.name })
        .from(schema.user)
        .where(eq(schema.user.id, context.principalId))
        .limit(1);
      void sendTeamInvitationEmail({
        email: invitation.email,
        acceptUrl: acceptUrl.toString(),
        schoolName: schoolRow?.name ?? "your CourseLit school",
        inviterName: inviterRow?.name ?? null,
        expiresAt: invitation.expiresAt,
        timeZone: schoolRow?.timeZone ?? null,
      }).catch((error) => {
        deps.observability?.captureException({
          error,
          source: "team.invitation.email",
        });
      });
    };
    const resendInvitationMatch =
      /^\/v1\/school\/team\/invitations\/([^/]+)\/resend$/.exec(path);
    if (request.method === "POST" && resendInvitationMatch) {
      const limited = await inviteLimitCheck(deps, context.tenantId!, "resend");
      if (limited) return errorResponse(limited);
      const result = await resendInvitation(
        deps.db,
        context,
        decodeURIComponent(resendInvitationMatch[1]!),
        deps.clock,
      );
      if (result.ok) {
        await inviteSent(deps, context, "team");
        // The old link stops working, so the new one is emailed (#1086).
        await emailTeamInvitation(result);
      }
      return result.ok ? { status: 200, body: result } : errorResponse(result.error);
    }
    const teamInvitationMatch = /^\/v1\/school\/team\/invitations\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && teamInvitationMatch) {
      const result = await revokeInvitation(
        deps.db,
        context,
        decodeURIComponent(teamInvitationMatch[1]!),
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }
    if (
      request.method === "POST" &&
      (path === "/v1/invitations" || path === "/v1/school/team/invitations")
    ) {
      const input = request.body as
        | {
            email?: unknown;
            permissions?: unknown;
            presetId?: unknown;
          }
        | undefined;
      const permissions = Array.isArray(input?.permissions) ? input.permissions : [];
      const email = contract.createInvitation.body.shape.email.safeParse(
        typeof input?.email === "string" ? input.email.trim() : undefined,
      );
      if (
        !email.success ||
        !permissions.every(
          (value): value is CourseLitPermission =>
            typeof value === "string" &&
            (COURSELIT_PERMISSIONS as readonly string[]).includes(value),
        )
      ) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const limited = await inviteLimitCheck(deps, context.tenantId!, "team");
      if (limited) return errorResponse(limited);
      const result = await createInvitation(
        deps.db,
        context,
        {
          email: email.data,
          permissions,
          presetId: typeof input?.presetId === "string" ? input.presetId : undefined,
        },
        deps.clock,
      );
      if (result.ok) {
        await inviteSent(deps, context, "team");
        trackProductEvent({
          event: ProductEvent.TEAM_MEMBER_INVITED,
          userId: context.principalId,
          schoolId: school.value.publicId,
        });
        await emailTeamInvitation({ ...result, email: email.data.toLowerCase() });
      }
      return result.ok ? { status: 201, body: result } : errorResponse(result.error);
    }
    const invitationMatch = /^\/v1\/invitations\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && invitationMatch) {
      const result = await revokeInvitation(
        deps.db,
        context,
        decodeURIComponent(invitationMatch[1]!),
        deps.clock,
      );
      return result.ok ? { status: 204, body: undefined } : errorResponse(result.error);
    }

    const salesPageMatch = /^\/v1\/sales-pages\/(product|community)\/([^/]+)$/.exec(
      path,
    );
    if (request.method === "GET" && salesPageMatch) {
      if (!context.permissions.has("storefront:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const salesPage = await getSalesPage(
        deps.db,
        context.tenantId!,
        salesPageMatch[1] as "product" | "community",
        decodeURIComponent(salesPageMatch[2]!),
      );
      return salesPage
        ? { status: 200, body: salesPage }
        : errorResponse(createPlatformError("not_found"));
    }

    if (request.method === "GET" && path === "/v1/products") {
      const parsed = listProductsQuerySchema.safeParse({
        cursor: query.get("cursor") ?? undefined,
        limit: query.get("limit") ?? undefined,
        kind: query.get("kind") ?? undefined,
      });
      if (!parsed.success)
        return errorResponse(createPlatformError("validation_failed"));
      const result = await listProducts(
        deps.db,
        context,
        school.value.publicId,
        parsed.data,
      );
      if (!result.ok) return errorResponse(result.error);
      return {
        status: 200,
        body: { items: result.value, nextCursor: result.nextCursor },
      };
    }

    if (request.method === "POST" && path === "/v1/products") {
      const parsed = createProductBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await createProduct(
        deps.db,
        context,
        school.value.publicId,
        parsed.data,
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      return { status: 201, body: result.value };
    }

    const productAnalyticsMatch = /^\/v1\/products\/([^/]+)\/analytics$/.exec(path);
    if (request.method === "GET" && productAnalyticsMatch) {
      const parsedRange = productAnalyticsRangeSchema.safeParse(
        query.get("range") ?? "7d",
      );
      if (!parsedRange.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await getProductAnalytics(
        deps.db,
        context,
        decodeURIComponent(productAnalyticsMatch[1]!),
        parsedRange.data,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const productCustomersMatch = /^\/v1\/products\/([^/]+)\/customers$/.exec(path);
    if (request.method === "GET" && productCustomersMatch) {
      const page = Number(query.get("page") ?? "1");
      const limit = Number(query.get("limit") ?? "25");
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
      ) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const trialing = query.get("trialing");
      if (trialing !== null && trialing !== "true" && trialing !== "false") {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await listProductCustomers(deps.db, context, {
        productPublicId: decodeURIComponent(productCustomersMatch[1]!),
        query: query.get("q") ?? undefined,
        trialing: trialing === "true",
        page,
        limit,
        now: deps.clock.now(),
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const productCustomerProgressMatch =
      /^\/v1\/products\/([^/]+)\/customers\/([^/]+)\/progress$/.exec(path);
    if (request.method === "GET" && productCustomerProgressMatch) {
      const result = await getProductCustomerProgress(deps.db, context, {
        productPublicId: decodeURIComponent(productCustomerProgressMatch[1]!),
        customerPublicId: decodeURIComponent(productCustomerProgressMatch[2]!),
      });
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const productCustomerSubscriptionCancelMatch =
      /^\/v1\/products\/([^/]+)\/customers\/([^/]+)\/subscription\/cancel$/.exec(path);
    if (request.method === "POST" && productCustomerSubscriptionCancelMatch) {
      const result = await cancelProductCustomerSubscription(
        deps.db,
        context,
        {
          productPublicId: decodeURIComponent(
            productCustomerSubscriptionCancelMatch[1]!,
          ),
          customerPublicId: decodeURIComponent(
            productCustomerSubscriptionCancelMatch[2]!,
          ),
        },
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const productCustomerRemoveAccessMatch =
      /^\/v1\/products\/([^/]+)\/customers\/([^/]+)\/remove-access$/.exec(path);
    if (request.method === "POST" && productCustomerRemoveAccessMatch) {
      const result = await removeProductCustomerAccess(
        deps.db,
        context,
        {
          productPublicId: decodeURIComponent(productCustomerRemoveAccessMatch[1]!),
          customerPublicId: decodeURIComponent(productCustomerRemoveAccessMatch[2]!),
        },
        deps.clock,
        deps.paymentProvider,
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }

    const noteMatch = /^\/v1\/products\/([^/]+)$/.exec(path);
    if (request.method === "GET" && noteMatch) {
      // Admin product read. Storefront visitors and learners use
      // `/v1/public/:schoolId/products/:productId`.
      if (!context.permissions.has("products:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const result = await getProduct(
        deps.db,
        { schoolId: school.value.schoolId, publicId: school.value.publicId },
        decodeURIComponent(noteMatch[1]!),
        { kind: "admin" },
        deps.clock.now(),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "PATCH" && noteMatch) {
      const parsed = updateProductBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const result = await updateProduct(
        deps.db,
        context,
        school.value.publicId,
        decodeURIComponent(noteMatch[1]!),
        parsed.data,
        deps.clock,
        deps.paymentProvider,
      );
      if (!result.ok) return errorResponse(result.error);
      return { status: 200, body: result.value };
    }
    if (request.method === "DELETE" && noteMatch) {
      const result = await deleteProduct(
        deps.db,
        context,
        deps.mediaLit,
        decodeURIComponent(noteMatch[1]!),
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      return { status: 200, body: result.value };
    }

    const createLessonMatch = /^\/v1\/products\/([^/]+)\/lessons$/.exec(path);
    if (request.method === "POST" && createLessonMatch) {
      const parsed = createLessonBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const scormRefused = await scormPlanError(scormDeps(deps), context.tenantId!, {
        kind: "create",
        type: parsed.data.type,
      });
      if (scormRefused) return errorResponse(scormRefused);
      const result = await createLesson(
        deps.db,
        context,
        decodeURIComponent(createLessonMatch[1]!),
        {
          ...parsed.data,
          unavailable:
            parsed.data.content !== undefined || parsed.data.markdown !== undefined
              ? await lessonBlockAvailability(scormDeps(deps), context.tenantId!)
              : undefined,
          dripAt:
            parsed.data.dripAt === undefined
              ? undefined
              : parsed.data.dripAt === null
                ? null
                : new Date(parsed.data.dripAt),
        },
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      return { status: 201, body: result.value };
    }
    const processScormMatch = /^\/v1\/lessons\/([^/]+)\/scorm\/process$/.exec(path);
    if (request.method === "POST" && processScormMatch) {
      const parsed = processScormPackageBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const scormRefused = await scormPlanError(scormDeps(deps), context.tenantId!, {
        kind: "process_package",
      });
      if (scormRefused) return errorResponse(scormRefused);
      const result = await processScormPackage(
        deps.db,
        context,
        decodeURIComponent(processScormMatch[1]!),
        parsed.data.mediaId,
        deps.mediaLit,
        deps.clock,
      );
      return result.ok
        ? { status: 200, body: { success: true, packageInfo: result.value } }
        : errorResponse(result.error);
    }
    if (request.method === "GET" && path === "/v1/lesson-content-format") {
      if (!context.permissions.has("products:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      return {
        status: 200,
        body: lessonContentFormat(
          await lessonBlockAvailability(scormDeps(deps), context.tenantId!),
        ),
      };
    }
    const lessonMatch = /^\/v1\/lessons\/([^/]+)$/.exec(path);
    if (request.method === "GET" && lessonMatch) {
      const result = await getLesson(
        deps.db,
        context,
        decodeURIComponent(lessonMatch[1]!),
      );
      return result.ok
        ? { status: 200, body: result.value }
        : errorResponse(result.error);
    }
    if (request.method === "DELETE" && lessonMatch) {
      const result = await deleteLesson(
        deps.db,
        context,
        decodeURIComponent(lessonMatch[1]!),
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      return { status: 200, body: result.value };
    }
    if (request.method === "PATCH" && lessonMatch) {
      const parsed = updateLessonBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      if (
        parsed.data.mediaId !== undefined ||
        parsed.data.content !== undefined ||
        parsed.data.markdown !== undefined
      ) {
        const scormRefused = await scormPlanError(scormDeps(deps), context.tenantId!, {
          kind: "update",
          lessonType: await lessonType(
            deps.db,
            context.tenantId!,
            decodeURIComponent(lessonMatch[1]!),
          ),
          mediaId: parsed.data.mediaId,
          content: parsed.data.content ?? parsed.data.markdown,
        });
        if (scormRefused) return errorResponse(scormRefused);
      }
      const result = await updateLesson(
        deps.db,
        context,
        decodeURIComponent(lessonMatch[1]!),
        {
          ...parsed.data,
          // Content writes and making a lesson live (which publishes its
          // draft) both check the blocks the school may add now.
          unavailable:
            parsed.data.content !== undefined ||
            parsed.data.markdown !== undefined ||
            parsed.data.status === "published"
              ? await lessonBlockAvailability(scormDeps(deps), context.tenantId!)
              : undefined,
          dripAt:
            parsed.data.dripAt === undefined
              ? undefined
              : parsed.data.dripAt === null
                ? null
                : new Date(parsed.data.dripAt),
        },
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      return { status: 200, body: result.value };
    }
    const lessonDraftMatch =
      /^\/v1\/lessons\/([^/]+)\/(publish-content|discard-draft)$/.exec(path);
    if (request.method === "POST" && lessonDraftMatch) {
      const parsed = lessonDraftActionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const lessonPublicId = decodeURIComponent(lessonDraftMatch[1]!);
      const result =
        lessonDraftMatch[2] === "publish-content"
          ? await publishLessonContent(
              deps.db,
              context,
              lessonPublicId,
              {
                ...parsed.data,
                unavailable: await lessonBlockAvailability(
                  scormDeps(deps),
                  context.tenantId!,
                ),
              },
              deps.clock,
            )
          : await discardLessonDraft(
              deps.db,
              context,
              lessonPublicId,
              parsed.data,
              deps.clock,
            );
      if (!result.ok) return errorResponse(result.error);
      return { status: 200, body: result.value };
    }
    if (request.method === "POST" && path === "/v1/memberships") {
      if (!context.permissions.has("contacts:write")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const input = request.body as
        | { productId?: unknown; email?: unknown; name?: unknown }
        | undefined;
      if (typeof input?.productId !== "string" || typeof input.email !== "string") {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const limited = await inviteLimitCheck(deps, context.tenantId!, "product");
      if (limited) return errorResponse(limited);
      const result = await grantLearnerMembership(
        deps.db,
        {
          schoolId: context.tenantId!,
          publicSchoolId: school.value.publicId,
          actorId: context.principalId,
          productPublicId: input.productId,
          email: input.email,
          name: typeof input.name === "string" ? input.name : "Learner",
          requestId: context.requestId,
        },
        deps.clock,
      );
      if (!result.ok) return errorResponse(result.error);
      await inviteSent(deps, context, "product");
      return { status: 201, body: result.value };
    }

    if (request.method === "POST" && path === "/v1/school/billing/checkout") {
      if (deps.billingMode === "oss") {
        return errorResponse(
          createPlatformError("validation_failed", {
            safeDetails: { reason: "billing_not_available" },
          }),
        );
      }
      const parsed = startSchoolBillingCheckoutBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return errorResponse(createPlatformError("validation_failed"));
      }
      const checkout = await startSchoolCheckout({
        db: deps.db,
        billing: deps.billing,
        clock: deps.clock,
        principalId: auth.principalId,
        schoolInternalId: context.tenantId!,
        plan: parsed.data.plan,
        interval: parsed.data.interval,
        catalogRevision: parsed.data.catalogRevision,
        returnUrl: `${deps.auth.webOrigin.replace(/\/$/, "")}/onboarding/setup?checkout=return`,
        session: await readBillingSession(deps.auth, request.headers),
      });
      return checkout.ok
        ? { status: 200, body: { checkoutUrl: checkout.checkoutUrl } }
        : errorResponse(checkout.error);
    }
    if (request.method === "GET" && path === "/v1/school/billing/usage") {
      return {
        status: 200,
        body: { items: await schoolUsage(storageDeps(deps), context.tenantId!) },
      };
    }
    if (request.method === "GET" && path === "/v1/school/billing") {
      return {
        status: 200,
        body: await readSchoolPlan({
          viewerId: auth.principalId,
          billing: deps.billing,
          billingMode: deps.billingMode,
          schoolInternalId: context.tenantId!,
          db: deps.db,
          now: deps.clock.now(),
        }),
      };
    }
    if (
      request.method === "POST" &&
      (path === "/v1/school/billing/cancel" || path === "/v1/school/billing/resume")
    ) {
      if (deps.billingMode === "oss") {
        return errorResponse(
          createPlatformError("validation_failed", {
            safeDetails: { reason: "billing_not_available" },
          }),
        );
      }
      const changed = await changeSchoolCancellation({
        publicSchoolId: school.value.publicId,
        requestId: context.requestId,
        clock: deps.clock,
        db: deps.db,
        billing: deps.billing,
        principalId: auth.principalId,
        schoolInternalId: context.tenantId!,
        session: await readBillingSession(deps.auth, request.headers),
        action: path.endsWith("/cancel") ? "cancel" : "resume",
      });
      if (!changed.ok) return errorResponse(changed.error);
      return {
        status: 200,
        body: {
          plan: await readSchoolPlan({
          viewerId: auth.principalId,
            billing: deps.billing,
            billingMode: deps.billingMode,
            schoolInternalId: context.tenantId!,
          }),
        },
      };
    }
    if (path === "/v1/school/onboarding") {
      const plan = await schoolPlan(
        {
          db: deps.db,
          billing: deps.billing.billing,
          mode: deps.billingMode,
          clock: deps.clock,
        },
        context.tenantId!,
      );
      const billing = {
        required: deps.billingMode === "cloud",
        entitled: plan.kind === "oss" || plan.kind === "paid" || plan.kind === "trial",
        // A checkout trial was bought at checkout, so a return from it is confirmed.
        paid:
          plan.kind === "oss" ||
          plan.kind === "paid" ||
          (plan.kind === "trial" && plan.source === "checkout"),
        trialEndsAt:
          plan.kind === "trial" ? (plan.endsAt?.toISOString() ?? null) : null,
      };
      if (request.method === "GET") {
        return {
          status: 200,
          body: await readSchoolOnboarding(
            deps.db,
            { schoolId: context.tenantId!, principalId: auth.principalId, billing },
            deps.clock,
          ),
        };
      }
      if (request.method === "PATCH") {
        const parsed = updateSchoolOnboardingBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return errorResponse(createPlatformError("validation_failed"));
        }
        return {
          status: 200,
          body: await updateSchoolOnboarding(
            deps.db,
            {
              schoolId: context.tenantId!,
              principalId: auth.principalId,
              billing,
              patch: parsed.data,
              onTransition: (previous, next) => {
                for (const item of onboardingTransitionEvents(previous, next)) {
                  trackProductEvent({
                    event: item.event,
                    userId: auth.principalId,
                    schoolId: school.value.publicId,
                    properties: { step: item.step },
                  });
                }
              },
            },
            deps.clock,
          ),
        };
      }
    }

    if (request.method === "GET" && path === "/v1/billing/entitlement") {
      if (!context.permissions.has("billing:read")) {
        return errorResponse(createPlatformError("forbidden"));
      }
      const state = await deps.billing.billing.commercialState(context.tenantId!);
      return {
        status: 200,
        body: {
          schoolId: school.value.publicId,
          activePaidPlan: state.activePaidPlan,
          entitled: state.activePaidPlan !== null,
          subscriptionStatus: state.subscriptionStatus,
        },
      };
    }

    return errorResponse(createPlatformError("not_found"));
  } catch (thrown) {
    console.error("[dispatch uncaught error]", thrown);
    const err = captureAndMapException(thrown, (error) =>
      deps.observability?.captureException({
        error,
        source: "http.dispatch",
        context: {
          method: request.method,
          path: request.path,
          school_id: headerSchoolId(request.headers) ?? undefined,
          request_id:
            typeof request.headers["x-request-id"] === "string"
              ? request.headers["x-request-id"]
              : undefined,
        },
      }),
    );
    const resp = errorResponse(err);
    if (process.env.NODE_ENV !== "production") {
      const baseBody =
        resp.body && typeof resp.body === "object"
          ? (resp.body as Record<string, unknown>)
          : {};
      return {
        ...resp,
        body: {
          ...baseBody,
          debug:
            thrown instanceof Error
              ? { message: thrown.message, stack: thrown.stack }
              : String(thrown),
        },
      };
    }
    return resp;
  }
}
