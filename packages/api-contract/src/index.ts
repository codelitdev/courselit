import { LEARNER_LOCALES } from "@courselit/learner-i18n/locales";
import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { buildMcpParityManifest } from "./mcp-parity.js";
import { MAX_TRIAL_DAYS } from "./payment-trials.js";
import { UNAVAILABLE_PAGE_BLOCKS } from "./page-blocks.js";
import { SCORM_MAX_UPDATES, SCORM_VALUE_MAX_LENGTH } from "./scorm.js";
import { COURSELIT_PERMISSIONS } from "./team-permissions.js";

export * from "./learner-avatar.js";
export * from "./marketing-preference.js";
export * from "./order-bump.js";
import {
  ORDER_BUMP_DESCRIPTION_MAX_LENGTH,
  ORDER_BUMP_HEADLINE_MAX_LENGTH,
} from "./order-bump.js";
export * from "./page-blocks.js";
export * from "./payment-webhooks.js";
export * from "./payment-trials.js";
export * from "./safe-redirect.js";
export * from "./school-branding.js";
export * from "./school-name.js";
export * from "./school-subdomain.js";
export * from "./scorm.js";
export * from "./space-icons.js";
export * from "./team-permissions.js";
export * from "./youtube.js";
export * from "./community-content.js";
export * from "./member-profile.js";
export * from "./community-welcome.js";
export * from "./community-gamification.js";
export * from "./community-mentions.js";
export * from "./community-feed.js";
import {
  COMMUNITY_FEED_SORTS,
  COMMUNITY_FEED_TOP_PERIODS,
  DEFAULT_COMMUNITY_FEED_SORT,
  DEFAULT_COMMUNITY_FEED_TOP_PERIOD,
} from "./community-feed.js";
import { MENTION_SUGGESTIONS_LIMIT } from "./community-mentions.js";
import { COMMUNITY_WELCOME_MESSAGE_MAX } from "./community-welcome.js";
import {
  CHALLENGE_BONUS_POINTS_MAX,
  CHALLENGE_DESCRIPTION_MAX,
  CHALLENGE_GOAL_MAX,
  CHALLENGE_TITLE_MAX,
  COMMUNITY_CHALLENGE_GOALS,
  COMMUNITY_LEADERBOARD_PERIODS,
  COMMUNITY_POINTS_MAX,
  REACTION_POINTS_DAILY_CAP_MAX,
} from "./community-gamification.js";
import {
  COMMUNITY_PROFILE_FIELD_OPTIONS_MAX,
  COMMUNITY_PROFILE_FIELD_VALUE_MAX,
  COMMUNITY_PROFILE_FIELDS_MAX,
  isProfileLinkUrl,
  PROFILE_HEADLINE_MAX,
  PROFILE_LINKS_MAX,
  PROFILE_LOCATION_MAX,
} from "./member-profile.js";
import {
  EVENT_AUDIENCES,
  EVENT_DESCRIPTION_MAX_LENGTH,
  EVENT_RSVP_RESPONSES,
  EVENT_STATUSES,
  EVENT_TITLE_MAX_LENGTH,
  EVENT_URL_MAX_LENGTH,
  isValidTimeZone,
  parseEventAudiences,
} from "./events.js";
export * from "./events.js";
import { canonicalTimeZone } from "./time-zones.js";
export * from "./time-zones.js";
import {
  COMMUNITY_POST_DRAFT_FAILURES,
  COMMUNITY_POST_DRAFT_REPEATS,
  COMMUNITY_POST_DRAFT_STATUSES,
} from "./community-post-drafts.js";
export * from "./community-post-drafts.js";
import {
  COMMUNITY_POLL_MAX_DURATION_DAYS,
  COMMUNITY_POLL_MAX_OPTIONS,
  COMMUNITY_POLL_MIN_OPTIONS,
  COMMUNITY_POLL_OPTION_MAX_LENGTH,
  COMMUNITY_POLL_QUESTION_MAX_LENGTH,
  communityPollOptionsAreUnique,
} from "./community-polls.js";
export * from "./community-polls.js";
import {
  DIRECT_MESSAGE_CANNOT_SEND_REASONS,
  DIRECT_MESSAGE_POLICIES,
} from "./direct-messages.js";
export * from "./direct-messages.js";
import { COMMUNITY_CONTENT_MAX_LENGTH } from "./community-content.js";

import {
  containsQuizAnswers,
  evaluateQuizBodySchema,
  quizAttemptSchema,
  quizEvaluationSchema,
} from "./quiz.js";
import { schoolNameSchema } from "./school-name.js";
import { isReservedSubdomain } from "./school-subdomain.js";
import { hasValidThemeColors } from "./website-theme.js";
import { youtubeVideoId } from "./youtube.js";

const c = initContract();

export const platformErrorSchema = z.object({
  code: z.enum([
    "unauthenticated",
    "credential_ambiguous",
    "tenant_required",
    "tenant_forbidden",
    "forbidden",
    "not_found",
    "conflict",
    "validation_failed",
    "rate_limited",
    "internal_error",
  ]),
  message: z.string(),
  details: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
});

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
  time: z.string(),
  /** The API's installed version (its package.json). */
  version: z.string(),
});

export const readinessResponseSchema = z.object({
  status: z.enum(["ready", "not_ready"]),
  checks: z.record(z.string(), z.boolean()),
});

/**
 * Shared media reference used by featured images, logos, banners, rich-text
 * images, and other media-bearing content. An owned CourseLit media item has
 * `mediaId`; an external or Unsplash image only has its URL.
 */
export const mediaRefSchema = z.object({
  mediaId: z.string().min(1).optional(),
  url: z.string().url(),
  thumbnailUrl: z.string().url().nullable().optional(),
  alt: z.string().max(1000).optional(),
  fileName: z.string().max(255).optional(),
  mimeType: z.string().max(200).optional(),
  byteSize: z.number().int().nonnegative().optional(),
  title: z.string().max(2000).optional(),
  kind: z.enum(["image", "video", "audio", "document", "other"]).optional(),
});

export type MediaRef = z.infer<typeof mediaRefSchema>;

export const productSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  kind: z.enum(["course", "download"]),
  status: z.enum(["draft", "published"]),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  featuredImage: mediaRefSchema.nullable(),
  privacy: z.enum(["public", "unlisted"]),
  leadMagnet: z.boolean(),
  certificate: z.boolean(),
  discussions: z.boolean(),
  discussionSpaceId: z.string().nullable(),
  /**
   * When the product first went live. Kept when it goes back to draft, so
   * "offline" can be told apart from "never launched".
   */
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const productListItemSchema = productSchema.extend({
  currency: z.string(),
  /** Lifetime revenue from succeeded payments, in the currency's minor unit. */
  salesAmountMinor: z.number().int().nonnegative(),
  customers: z.number().int().nonnegative(),
});

export const publicProductListItemSchema = productSchema.extend({
  currency: z.string(),
  priceMinor: z.number().int().nonnegative().nullable(),
  /** False when no plan can be bought (for example, only paid plans while the
   * school takes no payments). The sales page then says "Not on sale yet". */
  onSale: z.boolean(),
  /** How the plan behind `priceMinor` is billed: `priceMinor` is one payment
   * of it. All null when no plan can be bought. */
  planType: z.enum(["free", "onetime", "emi", "subscription"]).nullable(),
  billingInterval: z.enum(["month", "year"]).nullable(),
  installmentCount: z.number().int().positive().nullable(),
});

/**
 * A subscription's free trial: `trialing` while an unconverted trial still
 * gives access (its end is ahead, and staff haven't removed it), with the
 * trial's end and when it converted to a paid subscription. All three are
 * false or null for a subscription that never had a trial.
 */
const subscriptionTrialFields = {
  trialing: z.boolean(),
  trialEndsAt: z.string().nullable(),
  trialConvertedAt: z.string().nullable(),
};

/**
 * Lists only members on a free trial that still gives access (`true`); query
 * strings carry booleans as text.
 */
const trialingFilterSchema = z.enum(["true", "false"]).optional();

/**
 * A learner's recurring payment for a product. `cancelling` means renewal
 * stopped and access lasts until `accessUntil` (null when the provider did
 * not report a date: until the end of the billing period). `completed` is a
 * paid-off installment plan, which keeps access for good.
 */
export const productSubscriptionSchema = z.object({
  id: z.string(),
  planKind: z.enum(["subscription", "installment"]),
  status: z.enum([
    "active",
    "cancelling",
    "past_due",
    "cancelled",
    "expired",
    "completed",
  ]),
  provider: z.string().nullable(),
  currentPeriodEnd: z.string().nullable(),
  accessUntil: z.string().nullable(),
  installmentCount: z.number().int().positive().nullable(),
  installmentsPaid: z.number().int().nonnegative().nullable(),
  /** Learners may stop a subscription; installment plans cannot be stopped. */
  learnerCanCancel: z.boolean(),
  ...subscriptionTrialFields,
});
export type ProductSubscription = z.infer<typeof productSubscriptionSchema>;

export const learnerProductSchema = productSchema.extend({
  totalLessons: z.number().int().nonnegative(),
  completedLessonsCount: z.number().int().nonnegative(),
  certificateId: z.string().nullable(),
  downloaded: z.boolean(),
  subscription: productSubscriptionSchema.nullable(),
});

/** One line of a checkout: the plan being bought, or the ticked add-on. */
export const checkoutItemLineSchema = z.object({
  kind: z.enum(["main", "add_on"]),
  title: z.string(),
  planName: z.string(),
  /** The price before any discount code. */
  amountMinor: z.number().int().nonnegative(),
  /** Taken off this line by the discount code; only the main line has one. */
  discountAmountMinor: z.number().int().nonnegative(),
});

/**
 * One payment a learner made to this school, for a product or community, or a
 * free trial that hasn't converted (status `trialing`, nothing paid yet).
 */
export const learnerPurchaseSchema = z.object({
  /** Invoice id; the subscription id for a free trial. */
  id: z.string(),
  /** Order (checkout) number, shared by every payment of one purchase. */
  orderId: z.string(),
  /** Null for a free trial, which has no payment yet. */
  paymentId: z.string().nullable(),
  resourceType: z.enum(["product", "community"]),
  resourceId: z.string(),
  title: z.string(),
  productKind: z.enum(["course", "download"]).nullable(),
  productSlug: z.string().nullable(),
  /**
   * What the order was made of: the plan, then any add-on bought with it,
   * each with its own price.
   */
  items: z.array(checkoutItemLineSchema),
  planName: z.string(),
  planKind: z.enum(["free", "one_time", "subscription", "installment"]),
  amountMinor: z.number().int().nonnegative(),
  /** Money given back so far; a partly refunded purchase stays paid. */
  refundedAmountMinor: z.number().int().nonnegative(),
  /** The discount code this payment was discounted by, and by how much. */
  couponCode: z.string().nullable(),
  discountAmountMinor: z.number().int().nonnegative(),
  currency: z.string(),
  status: z.enum(["paid", "refunded", "disputed", "failed", "trialing"]),
  /** When the trial started, for a free trial. */
  purchasedAt: z.string(),
  /** A free trial's end (its access ends then unless it converts); else null. */
  trialEndsAt: z.string().nullable(),
  /**
   * When a free trial's access ended, at its end or earlier (the member was
   * removed, or the first charge failed); null while the trial still gives
   * access, and for payments.
   */
  trialEndedAt: z.string().nullable(),
  /**
   * For a subscription or its free trial, whether it still renews: `active`;
   * `cancelling` when it was cancelled and access lasts until `accessUntil`
   * (null when the payment provider didn't say); `past_due` when the last
   * payment failed and is being retried, without access meanwhile; or `ended`.
   * Every payment of the subscription carries the same value. Installments
   * report only `past_due`. Null for other purchases.
   */
  subscription: z
    .object({
      status: z.enum(["active", "cancelling", "past_due", "ended"]),
      accessUntil: z.string().nullable(),
    })
    .nullable(),
});

export const listProductsQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  kind: z.enum(["course", "download"]).optional(),
});

export const createProductBodySchema = z.object({
  kind: z.enum(["course", "download"]).default("course"),
  slug: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(8000).default(""),
  /** Downloads only: free for an email address. Also creates its one free plan. */
  leadMagnet: z.boolean().optional(),
});

export const updateProductBodySchema = z.object({
  status: z.enum(["draft", "published"]).optional(),
  slug: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(8000).optional(),
  featuredImage: mediaRefSchema.nullable().optional(),
  privacy: z.enum(["public", "unlisted"]).optional(),
  leadMagnet: z.boolean().optional(),
  certificate: z.boolean().optional(),
  discussions: z.boolean().optional(),
});

export const productCertificateTemplateSchema = z.object({
  id: z.string(),
  productId: z.string(),
  title: z.string(),
  subtitle: z.string(),
  description: z.string().max(400),
  signatureName: z.string(),
  signatureDesignation: z.string(),
  signatureImageId: z.string().nullable(),
  logoId: z.string().nullable(),
});
export const upsertProductCertificateTemplateBodySchema = z.object({
  title: z.string().max(200),
  subtitle: z.string().max(200),
  description: z.string().max(400),
  signatureName: z.string().max(200),
  signatureDesignation: z.string().max(200),
  signatureImageId: z.string().min(1).nullable(),
  logoId: z.string().min(1).nullable(),
});

/** Why an order bump can't be shown at checkout right now. */
export const orderBumpUnavailableReasonSchema = z.enum([
  // The plan it is on is no longer a one-time plan, or is archived.
  "plan_not_eligible",
  // The add-on product is a draft or has no active one-time plan.
  "add_on_unavailable",
  // The community now asks staff to approve new members.
  "community_requires_approval",
  // The plan already gives the add-on product, so it would be sold twice.
  "add_on_included",
]);

/**
 * An add-on offered at checkout for a plan: another product the learner can
 * tick to buy in the same payment.
 */
export const planOrderBumpSchema = z.object({
  id: z.string(),
  addOnProductId: z.string(),
  addOnProductTitle: z.string(),
  /** The add-on product's active one-time plan, sold through this offer. */
  addOnPlanId: z.string().nullable(),
  /** The add-on plan's own price. */
  listAmountMinor: z.number().int().nonnegative().nullable(),
  /** Replaces the add-on plan's price inside this offer; null keeps it. */
  specialAmountMinor: z.number().int().positive().nullable(),
  /** What the learner pays for the add-on: the lower of the two prices. */
  amountMinor: z.number().int().nonnegative().nullable(),
  /** The creator's headline; null shows a translated default. */
  headline: z.string().nullable(),
  description: z.string().nullable(),
  enabled: z.boolean(),
  /** False when the offer can't be shown, whether or not it is enabled. */
  available: z.boolean(),
  unavailableReason: orderBumpUnavailableReasonSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PlanOrderBump = z.infer<typeof planOrderBumpSchema>;

export const setPlanOrderBumpBodySchema = z
  .object({
    /** The product offered: its ID or slug. */
    addOnProductId: z.string().trim().min(1),
    specialAmountMinor: z.number().int().positive().nullable().default(null),
    headline: z
      .string()
      .trim()
      .max(ORDER_BUMP_HEADLINE_MAX_LENGTH)
      .nullable()
      .default(null)
      .transform((value) => value || null),
    description: z
      .string()
      .trim()
      .max(ORDER_BUMP_DESCRIPTION_MAX_LENGTH)
      .nullable()
      .default(null)
      .transform((value) => value || null),
    enabled: z.boolean().default(true),
  })
  .strict();
export type SetPlanOrderBumpBody = z.infer<typeof setPlanOrderBumpBodySchema>;

export const storefrontPlanSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  productId: z.string(),
  name: z.string(),
  description: z.string(),
  /**
   * Community plans only. When true the plan includes every published product
   * of the school, including ones published later, and `includedProducts` is
   * empty. Always false for product plans.
   */
  includesAllProducts: z.boolean(),
  /** Community plans only: the products the plan includes when it doesn't include all. */
  includedProducts: z.array(z.string()),
  providerProductId: z.string().nullable(),
  // `type` and the amount fields mirror CourseLit's production PaymentPlan
  // representation. `kind`/amountMinor remain derived target fields for the
  // checkout adapter and existing clients.
  type: z.enum(["free", "onetime", "emi", "subscription"]),
  kind: z.enum(["free", "one_time", "subscription", "installment"]),
  // This is a school-level projection, not a payment-plan input or column.
  currency: z.string(),
  oneTimeAmount: z.number().nullable(),
  emiAmount: z.number().nullable(),
  emiTotalInstallments: z.number().int().nullable(),
  subscriptionMonthlyAmount: z.number().nullable(),
  subscriptionYearlyAmount: z.number().nullable(),
  amountMinor: z.number().int().nonnegative(),
  billingInterval: z.enum(["month", "year"]).nullable(),
  installmentCount: z.number().int().min(2).nullable(),
  status: z.enum(["active", "archived"]),
  isDefault: z.boolean(),
  /**
   * Subscription plans only: the free trial's length in days, or null for none.
   * Staff responses give the plan's setting. Public responses give the trial
   * the storefront offers now, and null when the school's payment provider
   * can't honour it or the community requires approval.
   */
  trialDays: z.number().int().min(1).max(MAX_TRIAL_DAYS).nullable(),
  /** False lets a learner start the trial without a card (Stripe only). */
  trialRequiresPaymentMethod: z.boolean(),
  /**
   * Staff plan lists only: why checkout can't offer this plan's trial now
   * (`trial_unsupported`, `trial_days_out_of_range`,
   * `trial_requires_payment_method`, `trial_needs_open_community`), or null
   * when it can or the plan has no trial.
   */
  trialIssue: z.string().nullable().optional(),
  /**
   * The add-on offered at checkout for this plan. Only staff plan lists
   * include it; other responses leave it out.
   */
  orderBump: planOrderBumpSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const productAnalyticsRangeSchema = z.enum([
  "1d",
  "7d",
  "30d",
  "90d",
  "1y",
  "lifetime",
]);
export const activityRangeSchema = productAnalyticsRangeSchema;
/**
 * Percent change from the previous period of the same length. Null when the
 * previous period had nothing to compare with but this one has something (a
 * new figure, not "+100%"); 0 when both are empty.
 */
const analyticsGrowthSchema = z.number().nullable();
const productAnalyticsMetricSchema = z.object({
  count: z.number().int().nonnegative(),
  growth: analyticsGrowthSchema,
});
export const productAnalyticsSchema = z.object({
  productId: z.string(),
  range: productAnalyticsRangeSchema,
  currency: z.string(),
  sales: z.object({
    amountMinor: z.number().int().nonnegative(),
    growth: analyticsGrowthSchema,
    points: z.array(
      z.object({
        date: z.string(),
        amountMinor: z.number().int().nonnegative(),
      }),
    ),
  }),
  customers: productAnalyticsMetricSchema,
  completions: productAnalyticsMetricSchema,
  downloads: productAnalyticsMetricSchema,
  /**
   * Free trials that started in the period, how many of those have converted
   * to a paid subscription so far, and converted ÷ started (0 to 1; null when
   * none started). A trial adds nothing to sales until it converts.
   */
  trialsStarted: z.number().int().nonnegative(),
  trialsConverted: z.number().int().nonnegative(),
  trialConversionRate: z.number().min(0).max(1).nullable(),
  /**
   * The order bump on this product's plans, for the period. Null when the
   * product has no offer and no order bump activity.
   */
  orderBump: z
    .object({
      /** Checkout sessions that showed the offer. */
      shown: z.number().int().nonnegative(),
      /** Paid checkouts that included the add-on. */
      taken: z.number().int().nonnegative(),
      /** taken ÷ shown, from 0 to 1; null when the offer wasn't shown. */
      takeRate: z.number().min(0).max(1).nullable(),
      /** The add-on's share of those payments, less partial refunds. */
      revenue: z.object({
        amountMinor: z.number().int().nonnegative(),
        growth: analyticsGrowthSchema,
      }),
    })
    .nullable(),
});

export const productCustomerSchema = z.object({
  id: z.string(),
  membershipId: z.string(),
  name: z.string(),
  email: z.string().email(),
  avatar: mediaRefSchema.nullable(),
  accountStatus: z.enum(["active", "deactivated", "deletion_pending"]),
  membershipStatus: z.enum([
    "active",
    "payment_failed",
    "expired",
    "pending",
    "rejected",
    "paused",
  ]),
  subscriptionMethod: z.string().nullable(),
  subscriptionId: z.string().nullable(),
  subscription: productSubscriptionSchema.nullable(),
  signedUpAt: z.string(),
  lastActiveAt: z.string().nullable(),
  progress: z.object({
    completedLessons: z.number().int().nonnegative(),
    totalLessons: z.number().int().nonnegative(),
    percentage: z.number().int().min(0).max(100),
  }),
  /** Download products: whether the customer has downloaded the files. */
  downloaded: z.boolean(),
  /**
   * The free trial behind the customer's access, from `subscription`;
   * `trialing` only while that access is active.
   */
  ...subscriptionTrialFields,
});
export type ProductCustomer = z.infer<typeof productCustomerSchema>;

export const productCustomerAccessRemovedSchema = z.object({
  customerId: z.string(),
  membershipStatus: z.literal("expired"),
  subscription: productSubscriptionSchema.nullable(),
});
export type ProductCustomerAccessRemoved = z.infer<
  typeof productCustomerAccessRemovedSchema
>;

export const productCustomerProgressSchema = z.object({
  customer: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string().email(),
    avatar: mediaRefSchema.nullable(),
  }),
  lessons: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      completed: z.boolean(),
      completedAt: z.string().nullable(),
    }),
  ),
});
export type ProductCustomerProgress = z.infer<typeof productCustomerProgressSchema>;

export const listProductCustomersQuerySchema = z.object({
  q: z.string().optional(),
  /** `true` lists only customers on a free trial. */
  trialing: trialingFilterSchema,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const activityMetricSchema = z.object({
  count: z.number().nonnegative(),
  growth: analyticsGrowthSchema,
});
export const schoolOverviewSchema = z.object({
  range: activityRangeSchema,
  currency: z.string(),
  sales: z.object({
    amountMinor: z.number().int().nonnegative(),
    growth: analyticsGrowthSchema,
    points: z.array(
      z.object({
        date: z.string(),
        amountMinor: z.number().int().nonnegative(),
      }),
    ),
  }),
  customers: activityMetricSchema,
  communityMembers: activityMetricSchema,
  subscribers: activityMetricSchema,
  /**
   * Free trials that started in the period, how many of those have converted
   * to a paid subscription so far, and converted ÷ started (0 to 1; null when
   * none started). A trial adds nothing to sales until it converts.
   */
  trialsStarted: z.number().int().nonnegative(),
  trialsConverted: z.number().int().nonnegative(),
  trialConversionRate: z.number().min(0).max(1).nullable(),
});

export const communityAnalyticsQuerySchema = z.object({
  range: productAnalyticsRangeSchema.default("30d"),
  /** Only members on this community plan (its id); every plan when left out. */
  planId: z.string().trim().min(1).max(100).optional(),
});
const communityCountMetricSchema = z.object({
  count: z.number().int().nonnegative(),
  growth: analyticsGrowthSchema,
});
/**
 * A community's health for its owner. "Members" hold access to the community
 * (active, in a payment grace period, or paused). A member is active on a day
 * when they posted, commented, reacted, opened a feed or signed in.
 */
export const communityAnalyticsSchema = z.object({
  communityId: z.string(),
  range: productAnalyticsRangeSchema,
  planId: z.string().nullable(),
  currency: z.string(),
  /** Members holding access now. */
  members: z.number().int().nonnegative(),
  activeMembers: z.object({
    /** Members active today, in the last 7 days and in the last 30 days (UTC). */
    daily: z.number().int().nonnegative(),
    weekly: z.number().int().nonnegative(),
    monthly: z.number().int().nonnegative(),
    /** Members active at least once in the period. */
    period: communityCountMetricSchema,
    /** Members active on each day of the period. */
    points: z.array(
      z.object({ date: z.string(), count: z.number().int().nonnegative() }),
    ),
  }),
  posts: communityCountMetricSchema,
  comments: communityCountMetricSchema,
  /** Memberships that started giving access in the period. */
  joins: communityCountMetricSchema,
  /** Memberships that stopped giving access: left, ran out, removed or banned. */
  leaves: communityCountMetricSchema,
  /** leaves ÷ members at the start of the period; null with none then. */
  churnRate: z.number().nonnegative().nullable(),
  /** Per week (starting Monday, UTC) of the period. */
  weeks: z.array(
    z.object({
      weekStart: z.string(),
      posts: z.number().int().nonnegative(),
      comments: z.number().int().nonnegative(),
      joins: z.number().int().nonnegative(),
      leaves: z.number().int().nonnegative(),
    }),
  ),
  /** The busiest spaces of the period, by posts plus comments. */
  topSpaces: z.array(
    z.object({
      spaceId: z.string(),
      name: z.string(),
      posts: z.number().int().nonnegative(),
      comments: z.number().int().nonnegative(),
      /** Members who posted or commented there. */
      contributors: z.number().int().nonnegative(),
    }),
  ),
  /** Community payments received in the period, less refunds, in `currency`. */
  revenue: z.object({
    amountMinor: z.number().int().nonnegative(),
    growth: analyticsGrowthSchema,
    /** revenue ÷ members now; null without members. */
    perMemberMinor: z.number().int().nonnegative().nullable(),
  }),
  /** Monthly recurring revenue of live subscriptions now (yearly ones ÷ 12). */
  mrr: z.object({
    amountMinor: z.number().int().nonnegative(),
    subscriptions: z.number().int().nonnegative(),
  }),
});
export type CommunityAnalytics = z.infer<typeof communityAnalyticsSchema>;
const storefrontPlanInputFields = {
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).default(""),
  // Retained for the shared plan shape; product-owned plans reject non-empty
  // values because included products belong to community plans in main.
  includedProducts: z.array(z.string()).default([]),
  // Community plans only: include every published product, now and later.
  // When true, `includedProducts` is ignored and stored empty.
  includesAllProducts: z.boolean().default(false),
  // `type` and the amount fields preserve the production payment-plan model;
  // `kind`/minor-unit fields are the API's derived checkout representation.
  kind: z.enum(["free", "one_time", "subscription", "installment"]).optional(),
  type: z.enum(["free", "onetime", "emi", "subscription"]).optional(),
  oneTimeAmount: z.number().nonnegative().nullable().optional(),
  emiAmount: z.number().nonnegative().nullable().optional(),
  emiTotalInstallments: z.number().int().min(2).max(60).nullable().optional(),
  subscriptionMonthlyAmount: z.number().nonnegative().nullable().optional(),
  subscriptionYearlyAmount: z.number().nonnegative().nullable().optional(),
  amountMinor: z.number().int().nonnegative().optional(),
  billingInterval: z.enum(["month", "year"]).nullable().optional(),
  installmentCount: z.number().int().min(2).max(60).nullable().optional(),
  providerProductId: z.string().trim().min(1).max(200).nullable().optional(),
  /** Subscription plans only: days of free trial, or null for none. */
  trialDays: z.number().int().min(1).max(MAX_TRIAL_DAYS).nullable().optional(),
  /** False lets a learner start the trial without a card, when the provider allows it. */
  trialRequiresPaymentMethod: z.boolean().optional(),
} as const;
function requirePlanType(value: { kind?: unknown; type?: unknown }, ctx: z.RefinementCtx) {
  if (!value.kind && !value.type) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["type"] });
  }
}
export const createStorefrontPlanBodySchema = z
  .object({
    ...storefrontPlanInputFields,
  })
  .strict()
  .superRefine(requirePlanType);
export const updateStorefrontPlanBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2_000).optional(),
    includedProducts: z.array(z.string()).optional(),
    includesAllProducts: z.boolean().optional(),
    kind: z.enum(["free", "one_time", "subscription", "installment"]).optional(),
    type: z.enum(["free", "onetime", "emi", "subscription"]).optional(),
    oneTimeAmount: z.number().nonnegative().nullable().optional(),
    emiAmount: z.number().nonnegative().nullable().optional(),
    emiTotalInstallments: z.number().int().min(2).max(60).nullable().optional(),
    subscriptionMonthlyAmount: z.number().nonnegative().nullable().optional(),
    subscriptionYearlyAmount: z.number().nonnegative().nullable().optional(),
    amountMinor: z.number().int().nonnegative().optional(),
    billingInterval: z.enum(["month", "year"]).nullable().optional(),
    installmentCount: z.number().int().min(2).max(60).nullable().optional(),
    providerProductId: z.string().trim().min(1).max(200).nullable().optional(),
    trialDays: z.number().int().min(1).max(MAX_TRIAL_DAYS).nullable().optional(),
    trialRequiresPaymentMethod: z.boolean().optional(),
  })
  .strict();

export const communityPaymentPlanSchema = storefrontPlanSchema
  .omit({ productId: true })
  .extend({
    communityId: z.string(),
    /**
     * The creator badged this plan "Recommended" on the join page. At most one
     * active plan of a community has it. Unrelated to `isDefault`, which only
     * puts a plan first (and is set on the first plan automatically).
     */
    recommended: z.boolean(),
  });
/**
 * Public-safe summary of a product included with a community plan. Only
 * published products are listed, so drafts never leak to storefront visitors.
 */
export const publicIncludedProductSchema = z.object({
  id: z.string(),
  kind: z.enum(["course", "download"]),
  slug: z.string(),
  title: z.string(),
  featuredImage: mediaRefSchema.nullable(),
});
/** A community space a plan gives access to, as storefront visitors see it. */
export const publicUnlockedSpaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
});
export const publicCommunityPaymentPlanSchema = communityPaymentPlanSchema.extend({
  includedProductSummaries: z.array(publicIncludedProductSchema),
  /**
   * The community spaces the plan opens: those unlocked for this plan, plus
   * those unlocked for every member of the community. Course discussion
   * spaces are left out.
   */
  unlockedSpaces: z.array(publicUnlockedSpaceSchema),
});
const recommendedPlanField = {
  /** Badge the plan "Recommended" on the join page; clears it on the others. */
  recommended: z.boolean().optional(),
} as const;
export const createCommunityPaymentPlanBodySchema = z
  .object({
    ...storefrontPlanInputFields,
    ...recommendedPlanField,
  })
  .strict()
  .superRefine(requirePlanType);
export const updateCommunityPaymentPlanBodySchema =
  updateStorefrontPlanBodySchema.extend(recommendedPlanField);

/** A discount code as learners type it: letters, digits, `-` and `_`. */
export const COUPON_CODE_PATTERN = /^[A-Za-z0-9_-]+$/;
export const COUPON_CODE_MAX_LENGTH = 40;
/** A code as typed at checkout; matched ignoring case. */
export const couponCodeInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(COUPON_CODE_MAX_LENGTH);
export const couponDiscountTypeSchema = z.enum(["percent", "fixed"]);
/**
 * Subscription and installment plans: `once` discounts the first payment,
 * `repeating` the first `durationPayments`, `forever` every payment.
 */
export const couponDurationSchema = z.enum(["once", "repeating", "forever"]);
export const couponAppliesToSchema = z.enum(["all", "selected"]);
/** Why a code can't be used, as checkout reports it (`details.reason`). */
export const COUPON_REFUSAL_REASONS = [
  "coupon_not_found",
  "coupon_disabled",
  "coupon_not_started",
  "coupon_expired",
  "coupon_used_up",
  "coupon_customer_limit_reached",
  "coupon_not_applicable",
  "coupon_gateway_unsupported",
  /** The learner's free trial is available; a code can't be combined with it. */
  "coupon_trial_unsupported",
  /** What is left to pay is less than the payment provider can charge. */
  "coupon_below_minimum",
] as const;
export const couponRefusalReasonSchema = z.enum(COUPON_REFUSAL_REASONS);

/** A discount code applied to a checkout, as the learner sees it. */
export const checkoutCouponSchema = z.object({
  code: z.string(),
  discountType: couponDiscountTypeSchema,
  percentOff: z.number().int().nullable(),
  amountOffMinor: z.number().int().nullable(),
  duration: couponDurationSchema,
  durationPayments: z.number().int().nullable(),
});

/** What a discount code did to a checkout. */
const checkoutDiscountFields = {
  /** The code used, or null. */
  couponCode: z.string().nullable(),
  /** The plan's price before the code. */
  subtotalAmountMinor: z.number().int().nonnegative(),
  /** Taken off each discounted payment. */
  discountAmountMinor: z.number().int().nonnegative(),
} as const;

/** The derived state of a code: whether checkout would accept it now. */
export const couponStateSchema = z.enum([
  "active",
  "scheduled",
  "expired",
  "used_up",
  "disabled",
]);

export const couponSchema = z.object({
  id: z.string(),
  /** Upper case; learners may type it in any case. */
  code: z.string(),
  discountType: couponDiscountTypeSchema,
  /** Percent codes: 1 to 100. */
  percentOff: z.number().int().nullable(),
  /** Fixed codes: taken off each discounted payment, in the currency's minor unit. */
  amountOffMinor: z.number().int().nullable(),
  /** Fixed codes: the currency of `amountOffMinor` (the school currency). */
  currency: z.string().nullable(),
  appliesTo: couponAppliesToSchema,
  /** `selected` codes: products, communities and single plans it applies to. */
  productIds: z.array(z.string()),
  communityIds: z.array(z.string()),
  planIds: z.array(z.string()),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  maxRedemptions: z.number().int().nullable(),
  maxRedemptionsPerCustomer: z.number().int().nullable(),
  duration: couponDurationSchema,
  durationPayments: z.number().int().nullable(),
  /** Set by staff: `disabled` codes are refused at checkout. */
  status: z.enum(["active", "disabled"]),
  state: couponStateSchema,
  /** Purchases whose payment succeeded with this code. */
  redemptions: z.number().int().nonnegative(),
  /** Money taken from those purchases so far, net of refunds, in the school currency. */
  revenueMinor: z.number().int(),
  /** What the code took off those payments. */
  discountGivenMinor: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Coupon = z.infer<typeof couponSchema>;

const couponWriteFields = {
  code: z
    .string()
    .trim()
    .min(3)
    .max(COUPON_CODE_MAX_LENGTH)
    .regex(COUPON_CODE_PATTERN, {
      message: "Use letters, digits, - and _ only.",
    }),
  discountType: couponDiscountTypeSchema,
  percentOff: z.number().int().min(1).max(100).nullable(),
  /** In the school currency's minor unit: 500 is $5.00. */
  amountOffMinor: z.number().int().positive().nullable(),
  appliesTo: couponAppliesToSchema,
  productIds: z.array(z.string().min(1)).max(200),
  communityIds: z.array(z.string().min(1)).max(200),
  planIds: z.array(z.string().min(1)).max(200),
  startsAt: z.string().datetime({ offset: true }).nullable(),
  endsAt: z.string().datetime({ offset: true }).nullable(),
  maxRedemptions: z.number().int().positive().max(1_000_000).nullable(),
  maxRedemptionsPerCustomer: z.number().int().positive().max(1_000).nullable(),
  duration: couponDurationSchema,
  durationPayments: z.number().int().min(2).max(120).nullable(),
  status: z.enum(["active", "disabled"]),
} as const;

export const createCouponBodySchema = z
  .object({
    code: couponWriteFields.code,
    discountType: couponWriteFields.discountType,
    percentOff: couponWriteFields.percentOff.optional(),
    amountOffMinor: couponWriteFields.amountOffMinor.optional(),
    appliesTo: couponWriteFields.appliesTo.default("all"),
    productIds: couponWriteFields.productIds.default([]),
    communityIds: couponWriteFields.communityIds.default([]),
    planIds: couponWriteFields.planIds.default([]),
    startsAt: couponWriteFields.startsAt.optional(),
    endsAt: couponWriteFields.endsAt.optional(),
    maxRedemptions: couponWriteFields.maxRedemptions.optional(),
    maxRedemptionsPerCustomer: couponWriteFields.maxRedemptionsPerCustomer.optional(),
    duration: couponWriteFields.duration.default("once"),
    durationPayments: couponWriteFields.durationPayments.optional(),
    status: couponWriteFields.status.default("active"),
  })
  .strict();
export type CreateCouponBody = z.infer<typeof createCouponBodySchema>;

export const updateCouponBodySchema = z
  .object({
    code: couponWriteFields.code.optional(),
    discountType: couponWriteFields.discountType.optional(),
    percentOff: couponWriteFields.percentOff.optional(),
    amountOffMinor: couponWriteFields.amountOffMinor.optional(),
    appliesTo: couponWriteFields.appliesTo.optional(),
    productIds: couponWriteFields.productIds.optional(),
    communityIds: couponWriteFields.communityIds.optional(),
    planIds: couponWriteFields.planIds.optional(),
    startsAt: couponWriteFields.startsAt.optional(),
    endsAt: couponWriteFields.endsAt.optional(),
    maxRedemptions: couponWriteFields.maxRedemptions.optional(),
    maxRedemptionsPerCustomer: couponWriteFields.maxRedemptionsPerCustomer.optional(),
    duration: couponWriteFields.duration.optional(),
    durationPayments: couponWriteFields.durationPayments.optional(),
    status: couponWriteFields.status.optional(),
  })
  .strict();
export type UpdateCouponBody = z.infer<typeof updateCouponBodySchema>;

export const applyCheckoutCouponBodySchema = z.object({
  code: couponCodeInputSchema,
});

/**
 * A checkout attempt's state. `trial_started`: a free trial began; final like
 * `paid`, but nothing was charged yet. The first payment after the trial moves
 * it to `paid`.
 */
export const checkoutAttemptStatusSchema = z.enum([
  "pending",
  "paid",
  "trial_started",
  "failed",
  "cancelled",
  "refunded",
  "disputed",
]);

export const communityCheckoutSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  communityId: z.string(),
  planId: z.string(),
  provider: z.enum(["free", "stripe", "razorpay"]),
  status: checkoutAttemptStatusSchema,
  currency: z.string(),
  /** The first payment, after any discount code. */
  amountMinor: z.number().int().nonnegative(),
  ...checkoutDiscountFields,
  checkoutUrl: z.string().nullable(),
  checkoutData: z
    .object({
      provider: z.enum(["stripe", "razorpay"]),
      publicKey: z.string().optional(),
      orderId: z.string().optional(),
      subscriptionId: z.string().optional(),
      customerEmail: z.string().optional(),
      customerName: z.string().optional(),
      /** Notes Razorpay's in-page checkout attaches to the payment. */
      notes: z.record(z.string()).optional(),
    })
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const createLearnerCommunityCheckoutBodySchema = z.object({
  planId: z.string().min(1),
  joiningReason: z.string().max(2_000).default(""),
  returnUrl: z.string().url().optional(),
  /** A discount code to apply; the server works out the price. */
  couponCode: couponCodeInputSchema.optional(),
});

export const storefrontCheckoutSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  productId: z.string(),
  planId: z.string(),
  provider: z.enum(["free", "stripe", "razorpay"]),
  status: checkoutAttemptStatusSchema,
  currency: z.string(),
  /** The first payment, after any discount code. */
  amountMinor: z.number().int().nonnegative(),
  ...checkoutDiscountFields,
  checkoutUrl: z.string().nullable(),
  checkoutData: z
    .object({
      provider: z.enum(["stripe", "razorpay"]),
      publicKey: z.string().optional(),
      orderId: z.string().optional(),
      subscriptionId: z.string().optional(),
      customerEmail: z.string().optional(),
      customerName: z.string().optional(),
      /** Notes Razorpay's in-page checkout attaches to the payment. */
      notes: z.record(z.string()).optional(),
    })
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const checkoutSessionStartResponseSchema = z.union([
  storefrontCheckoutSchema,
  communityCheckoutSchema,
]);
export const paymentWebhookResponseSchema = z.object({
  received: z.boolean(),
  duplicate: z.boolean(),
  status: z.enum(["processed", "ignored"]),
});
export const createLearnerCheckoutBodySchema = z.object({
  planId: z.string().min(1),
  returnUrl: z.string().url().optional(),
  /** A discount code to apply; the server works out the price. */
  couponCode: couponCodeInputSchema.optional(),
});
export const createCheckoutSessionBodySchema = z
  .object({
    productId: z.string().min(1).optional(),
    communityId: z.string().min(1).optional(),
    planId: z.string().min(1),
  })
  .superRefine((value, ctx) => {
    if (Boolean(value.productId) === Boolean(value.communityId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["productId"],
        message: "Exactly one resource is required.",
      });
    }
  });
/**
 * The one extra product a checkout offers next to the plan being bought. The
 * headline and description are the school's own words, shown as written.
 */
export const checkoutSessionOrderBumpSchema = z.object({
  id: z.string(),
  headline: z.string().nullable(),
  description: z.string().nullable(),
  product: z.object({
    id: z.string(),
    title: z.string(),
    kind: z.enum(["course", "download"]),
    featuredImage: mediaRefSchema.nullable(),
  }),
  /** The add-on's own one-time price. */
  listAmountMinor: z.number().int().nonnegative(),
  /** What the learner pays for it; below the list price when on offer. */
  amountMinor: z.number().int().nonnegative(),
  /** The learner ticked it. */
  selected: z.boolean(),
});


export const storefrontCheckoutSessionSchema = z.object({
  id: z.string(),
  resourceType: z.enum(["product", "community"]),
  resourceId: z.string(),
  productId: z.string().nullable(),
  communityId: z.string().nullable(),
  planId: z.string(),
  productTitle: z.string().nullable(),
  productKind: z.enum(["course", "download"]).nullable(),
  communityName: z.string().nullable(),
  planName: z.string(),
  planDescription: z.string(),
  planType: z.enum(["free", "onetime", "emi", "subscription"]),
  currency: z.string(),
  /**
   * What the learner pays now: the first payment, after the discount code,
   * including the add-on when it is ticked.
   */
  amountMinor: z.number().int().nonnegative(),
  /** The price before the discount code, including a ticked add-on. */
  subtotalAmountMinor: z.number().int().nonnegative(),
  /** Taken off by the discount code; 0 without one. */
  discountAmountMinor: z.number().int().nonnegative(),
  /**
   * Subscription and installment plans whose discount ends: what each payment
   * costs after the discounted ones. Null when every payment is discounted,
   * or the plan has one payment.
   */
  laterAmountMinor: z.number().int().nonnegative().nullable(),
  coupon: checkoutCouponSchema.nullable(),
  billingInterval: z.enum(["month", "year"]).nullable(),
  installmentCount: z.number().int().nullable(),
  status: z.enum(["open", "completed", "expired"]),
  checkoutId: z.string().nullable(),
  checkoutStatus: checkoutAttemptStatusSchema.nullable(),
  expiresAt: z.string(),
  /**
   * The extra product offered at this checkout. Null when the plan has no
   * offer that can be shown, or the signed-in learner already owns it.
   */
  orderBump: checkoutSessionOrderBumpSchema.nullable(),
  /** What the total is made of: the plan, then the add-on when ticked. */
  items: z.array(checkoutItemLineSchema),
  /**
   * The free trial this checkout offers, in days, or null for none. When set
   * and `trialAvailable`, `amountMinor` is still the price after the trial;
   * nothing is due today.
   */
  trialDays: z.number().int().nullable(),
  /**
   * The signed-in learner can still start this trial. False when they have
   * used it (checkout then charges the normal price) or nobody is signed in.
   */
  trialAvailable: z.boolean(),
  /** When the trial converts to the first charge, if the trial starts now. */
  firstChargeAt: z.string().nullable(),
  /** False when the trial can start without a card (Stripe). */
  trialRequiresPaymentMethod: z.boolean(),
  /**
   * A refundable amount the provider charges to confirm the payment method
   * when the trial starts (Razorpay's ₹5 is 500), in the school's currency's
   * minor units; null when nothing is charged (Stripe) or no trial is offered.
   */
  trialVerificationAmountMinor: z.number().int().nonnegative().nullable(),
});
/** How checkout and the free enroll button show the "email me about other
 * courses" box: ticked (learners untick it to say no), unticked (learners
 * tick it to opt in), or hidden (checkout never subscribes anyone). */
export const checkoutMarketingBoxSchema = z.enum(["ticked", "unticked", "hidden"]);
export type CheckoutMarketingBox = z.infer<typeof checkoutMarketingBoxSchema>;

export const startCheckoutSessionBodySchema = z.object({
  returnUrl: z.string().url().optional(),
  joiningReason: z.string().max(2_000).optional(),
  /** The "email me about other courses" box was ticked when the learner
   * submitted. Leaving it unticked never changes an existing subscription,
   * and it is ignored while the school hides the box. */
  marketingConsent: z.boolean().optional(),
  /** The box's label as the learner saw it, kept in their consent history. */
  consentWording: z.string().max(2_000).optional(),
});

/** Enrolling in a free product without a checkout. It carries the same
 * "email me about other courses" box as checkout. */
export const createLearnerMembershipBodySchema = z.object({
  productId: z.string().min(1),
  marketingConsent: startCheckoutSessionBodySchema.shape.marketingConsent,
  consentWording: startCheckoutSessionBodySchema.shape.consentWording,
});

export const entitlementSchema = z.object({
  schoolId: z.string(),
  activePaidPlan: z.string().nullable(),
  entitled: z.boolean(),
  subscriptionStatus: z.string().nullable(),
});

/** A school's learner-side language: one of the supported codes. */
export const learnerLocaleSchema = z.enum(LEARNER_LOCALES);

export const schoolSchema = z.object({
  id: z.string(),
  name: z.string(),
  subdomain: z.string(),
  storefrontHost: z.string().nullable(),
  storefrontOrigin: z.string().nullable(),
  status: z.enum([
    "active",
    "pending_checkout",
    "imported",
    "read_only",
    "suspended",
    "maintenance",
    "migrating",
    "deleted",
  ]),
  /** The learner-side language (docs/learner-i18n-prd.md). */
  locale: learnerLocaleSchema,
  currency: z.string(),
  /** The school's IANA time zone, the default for events and scheduled posts;
   * null until the team picks one. */
  timeZone: z.string().nullable(),
  /** The owner asked to remove the "Powered by CourseLit" badge. */
  hideCourseLitBranding: z.boolean(),
  /** Pre-launch: the storefront's robots.txt keeps every crawler out. */
  hideFromSearch: z.boolean(),
  /** The storefront's robots.txt blocks AI training crawlers; AI search
   * crawlers stay allowed. On by default. */
  blockAiTraining: z.boolean(),
  /** The default subdomain sends visitors to the verified custom domain. */
  redirectDefaultDomain: z.boolean(),
  /** The "email me about other courses" box at checkout. */
  checkoutMarketingBox: checkoutMarketingBoxSchema,
  /** How much each learner may upload, in bytes. */
  learnerUploadLimitBytes: z.number().int(),
  permissions: z.array(z.string()).optional(),
  isOwner: z.boolean().optional(),
  selected: z.boolean().optional(),
  website: z
    .object({
      logo: mediaRefSchema.nullable(),
    })
    .nullable()
    .optional(),
});
/**
 * The payment webhook CourseLit registers on the school's provider account
 * when the keys are saved.
 */
export const paymentWebhookStatusSchema = z.object({
  url: z.string(),
  connected: z.boolean(),
  /** Why the last automatic registration failed. */
  error: z.string().nullable(),
});
/** What a payment provider can do for free trials (see `TrialCapability`). */
export const trialCapabilitySchema = z.discriminatedUnion("supported", [
  z.object({ supported: z.literal(false), reason: z.string() }),
  z.object({
    supported: z.literal(true),
    paymentMethod: z.enum(["always", "optional"]),
    maxDays: z.number().int().min(1).max(MAX_TRIAL_DAYS),
    trialDiscounts: z.boolean(),
    /** The refundable payment that confirms the payment method (Razorpay's ₹5). */
    verification: z
      .object({ amountMinor: z.number().int().nonnegative(), currency: z.string() })
      .optional(),
  }),
]);
export const schoolPaymentSettingsSchema = z.object({
  provider: z.enum(["stripe", "razorpay"]).nullable(),
  /** The school has taken payments, so its currency can no longer change. */
  currencyLocked: z.boolean(),
  stripe: z.object({
    publishableKey: z.string(),
    secretConfigured: z.boolean(),
    webhook: paymentWebhookStatusSchema,
  }),
  razorpay: z.object({
    keyId: z.string(),
    secretConfigured: z.boolean(),
    webhook: paymentWebhookStatusSchema,
  }),
  /** What the selected provider can do for free trials; unsupported without one. */
  trials: trialCapabilitySchema,
});
export type SchoolPaymentSettings = z.infer<typeof schoolPaymentSettingsSchema>;
export const updateSchoolPaymentSettingsBodySchema = z
  .object({
    provider: z.enum(["stripe", "razorpay"]).nullable().optional(),
    stripe: z
      .object({
        publishableKey: z.string().optional(),
        secretKey: z.string().optional(),
      })
      .optional(),
    razorpay: z
      .object({
        keyId: z.string().optional(),
        keySecret: z.string().optional(),
      })
      .optional(),
  })
  .strict();
export const websiteContentSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["page", "blog"]),
  slug: z.string(),
  status: z.enum(["draft", "published", "published_with_changes"]),
  /** Pages only: the site's shared header/footer have unpublished edits.
   * They are shared by every page, so publishing any page takes them live
   * and discarding any page's draft resets them. Status covers only the
   * page's own content. */
  sharedWidgetsHaveChanges: z.boolean().optional(),
  /** False for the home page and other pages the website needs. */
  deletable: z.boolean(),
  featuredImage: mediaRefSchema.nullable().optional(),
  excerpt: z.string().nullable().optional(),
  updatedAt: z.string().nullable().optional(),
});
export const salesPageSchema = z.object({
  resourceType: z.enum(["product", "community"]),
  resourceId: z.string(),
  slug: z.string(),
  pageId: z.string().nullable(),
});
export const websiteWidgetSchema = z.object({
  widgetId: z.string(),
  name: z.string().refine((name) => !UNAVAILABLE_PAGE_BLOCKS.includes(name), {
    message: "This block isn't available on CourseLit pages.",
  }),
  deletable: z.boolean(),
  moveable: z.boolean(),
  shared: z.boolean(),
  settings: z.record(z.string(), z.unknown()).optional(),
});
export const websitePageSchema = websiteContentSummarySchema.extend({
  pageId: z.string(),
  /** Increases with every change to the draft, shared header and footer included; send it back as `expectedContentVersion`. */
  contentVersion: z.number().int().positive(),
  deletable: z.boolean(),
  publishedAt: z.string().nullable().optional(),
  layout: z.array(websiteWidgetSchema),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  socialImage: z.record(z.string(), z.unknown()).nullable().optional(),
  robotsAllowed: z.boolean().nullable().optional(),
  draftLayout: z.array(websiteWidgetSchema),
  draftTitle: z.string().nullable().optional(),
  draftDescription: z.string().nullable().optional(),
  draftSocialImage: z.record(z.string(), z.unknown()).nullable().optional(),
  draftRobotsAllowed: z.boolean().nullable().optional(),
  createdAt: z.string().nullable().optional(),
  updatedAt: z.string().nullable().optional(),
  salesResourceType: z.enum(["product", "community"]).optional(),
  salesResourceId: z.string().optional(),
  salesResourceKind: z.enum(["course", "download"]).nullable().optional(),
});
export const websiteThemeSchema = z.object({
  themeId: z.string(),
  name: z.string(),
  style: z.record(z.string(), z.unknown()),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export const websiteBrandingSchema = z.object({
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  logo: mediaRefSchema.nullable(),
  themeId: z.string().nullable(),
});
export const updateSchoolWebsiteBrandingBodySchema = z
  .object({
    title: z.string().max(200).nullable().optional(),
    subtitle: z.string().max(500).nullable().optional(),
    logo: mediaRefSchema.nullable().optional(),
    themeId: z.string().nullable().optional(),
  })
  .strict();
const websiteThemeStyleSchema = z
  .record(z.string(), z.unknown())
  .refine(hasValidThemeColors, "Theme colors and shadows must be plain CSS values.");
export const createSchoolWebsiteThemeBodySchema = z
  .object({
    name: z.string().min(1),
    style: websiteThemeStyleSchema,
  })
  .strict();
export const updateSchoolWebsiteThemeBodySchema = z
  .object({
    name: z.string().min(1).optional(),
    style: websiteThemeStyleSchema.optional(),
  })
  .strict();
export const websiteBlogSchema = websiteContentSummarySchema.extend({
  blogId: z.string(),
  /** Increases with every change to the draft; send it back as `expectedContentVersion`. */
  contentVersion: z.number().int().positive(),
  publishedAt: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  content: z.record(z.string(), z.unknown()).nullable().optional(),
  excerpt: z.string().nullable().optional(),
  featuredImage: mediaRefSchema.nullable().optional(),
  meta: z.record(z.string(), z.unknown()),
  draftTitle: z.string(),
  draftContent: z.record(z.string(), z.unknown()),
  draftExcerpt: z.string().nullable().optional(),
  draftFeaturedImage: mediaRefSchema.nullable().optional(),
  draftMeta: z.record(z.string(), z.unknown()),
  createdAt: z.string().nullable().optional(),
  updatedAt: z.string().nullable().optional(),
});

// ---------------------------------------------------------------------------
// Cookie consent (storefront banner and consent log)
// ---------------------------------------------------------------------------

/** Consent categories, as consent tools name them (Cookiebot, Shopify, Wix). */
export const COOKIE_CATEGORIES = [
  "necessary",
  "preferences",
  "analytics",
  "marketing",
] as const;
export const cookieCategorySchema = z.enum(COOKIE_CATEGORIES);
export type CookieCategory = z.infer<typeof cookieCategorySchema>;
/** The categories a visitor can turn on or off; `necessary` is always on. */
export const OPTIONAL_COOKIE_CATEGORIES = [
  "preferences",
  "analytics",
  "marketing",
] as const;
export const optionalCookieCategorySchema = z.enum(OPTIONAL_COOKIE_CATEGORIES);
export type OptionalCookieCategory = z.infer<typeof optionalCookieCategorySchema>;

/** Where a code snippet is added: the end of `<head>` or of `<body>`. */
export const CODE_SNIPPET_LOCATIONS = ["head", "body"] as const;
export const codeSnippetLocationSchema = z.enum(CODE_SNIPPET_LOCATIONS);
/** The same limits as the shared consent package's `CODE_SNIPPET_LIMITS`. */
export const CODE_SNIPPET_LIMITS = {
  maxSnippets: 30,
  maxNameLength: 100,
  maxCodeLength: 16_384,
} as const;
const CODE_SNIPPET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * One piece of custom code a school added to every public page, such as an
 * analytics tag or a chat widget. Its untagged code waits until a visitor
 * accepts `category` (`necessary` runs at once); its `name` is listed to
 * visitors as a service of that category.
 */
export const codeSnippetSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  location: codeSnippetLocationSchema,
  category: cookieCategorySchema,
});
export type CodeSnippet = z.infer<typeof codeSnippetSchema>;

/** A snippet in an update. Without an `id` the server assigns one. */
export const codeSnippetInputSchema = z
  .object({
    id: z
      .string()
      .regex(CODE_SNIPPET_ID_PATTERN, {
        message: "Use letters, digits, - or _ (up to 64).",
      })
      .optional(),
    name: z.string().trim().min(1).max(CODE_SNIPPET_LIMITS.maxNameLength),
    code: z
      .string()
      .max(CODE_SNIPPET_LIMITS.maxCodeLength)
      .refine((value) => value.trim().length > 0, { message: "Code is required." }),
    location: codeSnippetLocationSchema,
    category: cookieCategorySchema,
  })
  .strict();
export type CodeSnippetInput = z.infer<typeof codeSnippetInputSchema>;

const cookieBannerTextSchema = (max: number) => z.string().trim().max(max);
/** A site path (`/privacy`) or an http(s) URL. */
const cookiePolicyUrlSchema = z
  .string()
  .trim()
  .max(2_000)
  .refine((value) => /^\/(?!\/)/.test(value) || /^https?:\/\/[^\s]+$/i.test(value), {
    message: "Use a path on your site (like /privacy) or an http(s) link.",
  });

/** One category's banner text: the school's description and the services
 * derived from its code snippets. */
export const cookieCategoryTextSchema = z.object({
  /** Null uses the banner's default description for the category. */
  description: z.string().nullable(),
  /** Read-only: the names of the code snippets that wait for this category,
   * e.g. "Google Analytics, PostHog"; null when none do. */
  services: z.string().nullable(),
});
const cookieCategoryTextInputSchema = z
  .object({
    description: cookieBannerTextSchema(1_000).nullable().optional(),
  })
  .strict();

export const cookieConsentSettingsSchema = z.object({
  /** Ask visitors for consent before gated code runs. Off runs all code at once. */
  enabled: z.boolean(),
  /** Bumped by CourseLit whenever what the banner shows changes; visitors are asked again. */
  revision: z.number().int(),
  /** Null uses the default title. */
  title: z.string().nullable(),
  /** Null uses the default description. */
  description: z.string().nullable(),
  /** Null links the school's privacy policy page (`/privacy`). */
  policyUrl: z.string().nullable(),
  /** The privacy policy link used when `policyUrl` is null; null when the
   * school has no published privacy page. */
  defaultPolicyUrl: z.string().nullable(),
  categories: z.object({
    preferences: cookieCategoryTextSchema,
    analytics: cookieCategoryTextSchema,
    marketing: cookieCategoryTextSchema,
  }),
  /** The optional categories the school's code snippets use, so the banner lists them. */
  categoriesInUse: z.array(optionalCookieCategorySchema),
});
export type CookieConsentSettings = z.infer<typeof cookieConsentSettingsSchema>;

export const updateCookieConsentSettingsBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    title: cookieBannerTextSchema(200).nullable().optional(),
    description: cookieBannerTextSchema(2_000).nullable().optional(),
    policyUrl: cookiePolicyUrlSchema.nullable().optional(),
    categories: z
      .object({
        preferences: cookieCategoryTextInputSchema.optional(),
        analytics: cookieCategoryTextInputSchema.optional(),
        marketing: cookieCategoryTextInputSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined));
export type UpdateCookieConsentSettingsBody = z.infer<
  typeof updateCookieConsentSettingsBodySchema
>;

/**
 * What the storefront's consent banner needs. `categories` lists only the
 * categories in use, in display order; when it is empty there is nothing to
 * gate and no banner shows.
 */
export const publicCookieConsentSchema = z.object({
  enabled: z.boolean(),
  revision: z.number().int(),
  categories: z.array(
    z.object({
      id: optionalCookieCategorySchema,
      description: z.string().nullable(),
      services: z.string().nullable(),
    }),
  ),
  title: z.string().nullable(),
  description: z.string().nullable(),
  policyUrl: z.string().nullable(),
});
export type PublicCookieConsent = z.infer<typeof publicCookieConsentSchema>;

/** Exactly what the banner showed at one revision, kept as proof of consent. */
export const cookieConsentSnapshotSchema = z.object({
  locale: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  policyUrl: z.string().nullable(),
  categories: z.array(
    z.object({
      id: optionalCookieCategorySchema,
      description: z.string().nullable(),
      services: z.string().nullable(),
    }),
  ),
});
export type CookieConsentSnapshot = z.infer<typeof cookieConsentSnapshotSchema>;

export const COOKIE_CONSENT_ACTIONS = ["accept_all", "reject_all", "custom"] as const;
export const cookieConsentActionSchema = z.enum(COOKIE_CONSENT_ACTIONS);

/** A visitor's decision, posted by the storefront banner. */
export const recordCookieConsentBodySchema = z
  .object({
    /** The random id in the visitor's consent cookie. */
    consentId: z.string().uuid(),
    revision: z.number().int().min(1),
    /** The accepted categories; `necessary` is implied. */
    categories: z.array(cookieCategorySchema).max(COOKIE_CATEGORIES.length),
    action: cookieConsentActionSchema,
  })
  .strict();
export type RecordCookieConsentBody = z.infer<typeof recordCookieConsentBodySchema>;

export const linkCookieConsentBodySchema = z
  .object({ consentId: z.string().uuid() })
  .strict();

/** One decision in a contact's cookie consent log. */
export const contactCookieConsentSchema = z.object({
  id: z.string(),
  consentId: z.string(),
  revision: z.number().int(),
  /** Accepted categories, always including `necessary`. */
  categories: z.array(cookieCategorySchema),
  action: cookieConsentActionSchema,
  /** The visitor's address with its last part removed. */
  anonymizedIp: z.string().nullable(),
  userAgent: z.string().nullable(),
  recordedAt: z.string(),
  /** What the banner showed at that revision. */
  shown: cookieConsentSnapshotSchema.nullable(),
});
export type ContactCookieConsent = z.infer<typeof contactCookieConsentSchema>;

/** Published site data exposed by CourseLit for learner/public rendering.
 * Only published fields are returned; drafts never leave the admin API. */
export const publicSiteSettingsSchema = z.object({
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  logo: mediaRefSchema.nullable(),
  themeId: z.string().nullable(),
  theme: z.record(z.string(), z.unknown()).nullable(),
  /** The school's code snippets, in injection order. Empty while the plan
   * keeps them to the owner (see `ownerOnlyCodeInjection`). */
  codeSnippets: z.array(codeSnippetSchema),
  /** The school has code to inject that only its owner sees for now (a
   * trial): the storefront fetches it through the owner's session. */
  ownerOnlyCodeInjection: z.boolean(),
  /** The cookie consent banner. Lists no categories while the code is the
   * owner's alone; the owner's code response carries their own. */
  cookieConsent: publicCookieConsentSchema,
  /** Where the "Powered by CourseLit" badge links; null hides the badge. */
  courseLitBadgeUrl: z.string().nullable(),
  /** Where "Report this site" links; null hides it (self-hosted servers). */
  reportAbuseUrl: z.string().nullable(),
  canonicalHost: z.string().nullable(),
  /** Where the storefront is reached, e.g. `https://learn.example.com`: the
   * verified custom domain, else the school's subdomain. For absolute URLs
   * in structured data and feeds. */
  siteOrigin: z.string().nullable(),
  /** The school has a published product (public or hidden) or a live
   * community, so learners have something to sign in to. */
  hasPublishedOffers: z.boolean(),
  /** The language of the learner-side site and emails. */
  locale: learnerLocaleSchema,
  /** Pre-launch: robots.txt keeps every crawler out. */
  hideFromSearch: z.boolean(),
  /** robots.txt blocks AI training crawlers. */
  blockAiTraining: z.boolean(),
  /** The "email me about other courses" box at checkout. */
  checkoutMarketingBox: checkoutMarketingBoxSchema,
});
/** One entry in a school's audit log. */
export const auditEventSchema = z.object({
  id: z.string(),
  action: z.string(),
  resourceType: z.string(),
  resourceId: z.string(),
  actor: z.object({
    kind: z.enum(["user", "system"]),
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
  createdAt: z.string(),
});
export const auditEventListQuerySchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const schoolCodeInjectionSchema = z.object({
  /** In injection order. */
  codeSnippets: z.array(codeSnippetSchema),
});
export type SchoolCodeInjection = z.infer<typeof schoolCodeInjectionSchema>;
/** The owner's own code during a trial, with the banner it runs behind. */
export const learnerSiteCodeInjectionSchema = schoolCodeInjectionSchema.extend({
  cookieConsent: publicCookieConsentSchema,
});
/**
 * Replaces the school's whole snippet list; its order is the injection order.
 * Ids must be unique; a snippet without one gets a new id.
 */
export const updateSchoolCodeInjectionBodySchema = z
  .object({
    codeSnippets: z
      .array(codeSnippetInputSchema)
      .max(CODE_SNIPPET_LIMITS.maxSnippets)
      .refine(
        (snippets) => {
          const ids = snippets.flatMap((snippet) => (snippet.id ? [snippet.id] : []));
          return new Set(ids).size === ids.length;
        },
        { message: "Each snippet id may appear once." },
      ),
  })
  .strict();
export type UpdateSchoolCodeInjectionBody = z.infer<
  typeof updateSchoolCodeInjectionBodySchema
>;
const publicSitemapEntrySchema = z.object({
  slug: z.string(),
  title: z.string(),
  updatedAt: z.string(),
});
/** What the storefront's sitemap.xml lists; the storefront builds the URLs. */
export const publicSiteSitemapSchema = z.object({
  pages: z.array(publicSitemapEntrySchema),
  products: z.array(publicSitemapEntrySchema),
  communities: z.array(publicSitemapEntrySchema),
  blogPosts: z.array(publicSitemapEntrySchema),
});
export const publicSitePageSchema = z.object({
  pageId: z.string(),
  name: z.string(),
  slug: z.string(),
  layout: z.array(websiteWidgetSchema),
  title: z.string().nullable(),
  description: z.string().nullable(),
  socialImage: mediaRefSchema.nullable(),
  robotsAllowed: z.boolean().nullable(),
  publishedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export const publicSiteBlogSchema = z.object({
  blogId: z.string(),
  slug: z.string(),
  title: z.string().nullable(),
  content: z.record(z.string(), z.unknown()).nullable(),
  excerpt: z.string().nullable(),
  featuredImage: mediaRefSchema.nullable(),
  meta: z.record(z.string(), z.unknown()),
  author: z.object({ name: z.string(), imageUrl: z.string().nullable() }).nullable(),
  createdAt: z.string(),
  publishedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export const updateSchoolWebsitePageBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    slug: z.string().trim().min(1).max(200).optional(),
    layout: z.array(websiteWidgetSchema).optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    socialImage: z.record(z.string(), z.unknown()).nullable().optional(),
    robotsAllowed: z.boolean().optional(),
    /** The `contentVersion` the change is based on; a mismatch fails with `conflict`. */
    expectedContentVersion: z.number().int().positive().optional(),
  })
  .strict();
export const updateSchoolWebsiteBlogBodySchema = z
  .object({
    slug: z.string().trim().min(1).max(200).optional(),
    title: z.string().optional(),
    content: z.record(z.string(), z.unknown()).optional(),
    excerpt: z.string().max(200).optional(),
    featuredImage: mediaRefSchema.nullable().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    /** The `contentVersion` the change is based on; a mismatch fails with `conflict`. */
    expectedContentVersion: z.number().int().positive().optional(),
  })
  .strict();
/** Publishing or discarding the draft of a website page or blog post. */
export const websiteDraftActionBodySchema = z.object({
  /** The `contentVersion` the editor last saw; a mismatch fails with `conflict`. */
  expectedContentVersion: z.number().int().positive().optional(),
});
export const createSchoolWebsitePageBodySchema = z
  .object({ name: z.string().trim().min(1).max(200) })
  .strict();
export const createSchoolWebsiteBlogBodySchema = z
  .object({ title: z.string().trim().min(1).max(200) })
  .strict();
/** An IANA time zone (not a bare UTC offset), in the runtime's canonical spelling. */
export const schoolTimeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((value, ctx) => {
    const zone = canonicalTimeZone(value);
    if (!zone) {
      ctx.addIssue({
        code: "custom",
        message: "Use an IANA time zone, such as Europe/Berlin.",
      });
      return z.NEVER;
    }
    return zone;
  });
export const updateSchoolBodySchema = z
  .object({
    /** The language learners see on the site and in emails. */
    locale: learnerLocaleSchema.optional(),
    currency: z
      .string()
      .trim()
      .length(3)
      .regex(/^[A-Za-z]{3}$/)
      .transform((value) => value.toUpperCase())
      .optional(),
    /** The school's IANA time zone, e.g. Europe/Berlin: the default for events
     * and scheduled posts. Stored in its canonical spelling. */
    timeZone: schoolTimeZoneSchema.optional(),
    /** Needs a paid plan (`remove_branding`) to turn on. */
    hideCourseLitBranding: z.boolean().optional(),
    /** Keep every crawler out of the storefront (pre-launch). */
    hideFromSearch: z.boolean().optional(),
    /** Block AI training crawlers; AI search crawlers stay allowed. */
    blockAiTraining: z.boolean().optional(),
    /** Send visitors of the default subdomain to the custom domain. Turning
     * it on needs a verified custom domain. */
    redirectDefaultDomain: z.boolean().optional(),
    /** Show the "email me about other courses" box at checkout ticked,
     * unticked, or not at all. */
    checkoutMarketingBox: checkoutMarketingBoxSchema.optional(),
    /** Each learner's upload budget: 1 MB to 1 GB. */
    learnerUploadLimitBytes: z
      .number()
      .int()
      .min(1024 * 1024)
      .max(1024 * 1024 * 1024)
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.locale !== undefined ||
      value.currency !== undefined ||
      value.timeZone !== undefined ||
      value.hideCourseLitBranding !== undefined ||
      value.hideFromSearch !== undefined ||
      value.blockAiTraining !== undefined ||
      value.redirectDefaultDomain !== undefined ||
      value.checkoutMarketingBox !== undefined ||
      value.learnerUploadLimitBytes !== undefined,
  );
export const schoolHostSchema = z.object({
  hostname: z.string(),
  kind: z.enum(["subdomain", "custom"]),
  verificationStatus: z.enum(["verified", "unverified"]),
  verifiedAt: z.string().nullable(),
  isPrimary: z.boolean(),
  verificationRecords: z
    .object({
      cnameTarget: z.string(),
      txtName: z.string(),
      txtValue: z.string(),
      kind: z.enum(["cname", "alias"]),
      txtSatisfied: z.boolean().nullable(),
      routingSatisfied: z.boolean().nullable(),
    })
    .nullable()
    .optional(),
});
export const createSchoolHostBodySchema = z.object({
  hostname: z.string().trim().min(3).max(253),
});
export const verifySchoolHostBodySchema = z.object({}).strict();
const mediaResourceTypes = [
  "school_branding",
  "website_page",
  "blog_artwork",
  "product_artwork",
  "product_content",
  "lesson_media",
  "lesson_content",
  "downloadable_file",
  "community_artwork",
  "community_content",
  "learner_avatar",
  "certificate_template",
  "email_content",
] as const;
export const mediaResourceTypeSchema = z.enum(mediaResourceTypes);
export const mediaCategorySchema = z.enum(["library", "user_uploads"]);
export const supportChatSettingsSchema = z.object({
  enabled: z.boolean(),
  teamId: z.string().nullable(),
  loaderUrl: z.string().url().nullable(),
});
export const createSupportSessionBodySchema = z.object({
  page: z.string().max(2_000),
  error: z
    .object({
      title: z.string().max(2_000).optional(),
      message: z.string().max(2_000).optional(),
    })
    .optional(),
});
export const supportSessionSchema = z.object({ token: z.string() });
export const mediaAccessPolicySchema = z.enum(["public", "private"]);
export const mediaSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  canonicalUrl: z.string().url(),
  thumbnailUrl: z.string().url().nullable(),
  fileName: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().positive(),
  width: z.number().int().nonnegative().nullable(),
  height: z.number().int().nonnegative().nullable(),
  kind: z.enum(["image", "video", "audio", "document", "other"]),
  category: mediaCategorySchema,
  altText: z.string(),
  caption: z.string(),
  accessPolicy: z.enum(["public", "private"]),
  status: z.enum(["active", "deleting"]),
  usageCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const mediaUploadAuthorizationSchema = z.object({
  uploadId: z.string(),
  uploadUrl: z.string().url(),
  uploadProtocol: z.enum(["direct", "tus"]),
  uploadMethod: z.enum(["PUT", "POST"]),
  uploadHeaders: z.record(z.string(), z.string()),
  uploadFields: z.record(z.string(), z.string()),
  expiresAt: z.string(),
});
export const staffMediaUploadAuthorizationSchema = mediaUploadAuthorizationSchema.extend({
  /** What the upload was authorized for. Send it back to save the upload. */
  authorizationToken: z.string(),
});
export const authorizeMediaUploadBodySchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(200),
  byteSize: z.number().int().positive().max(1_000_000_000),
  purpose: mediaResourceTypeSchema,
  accessPolicy: z.enum(["public", "private"]).default("private"),
});
export const finalizeMediaUploadBodySchema = z.object({
  uploadId: z.string().trim().min(1).max(255),
  /** From the upload authorization. It decides the file's purpose and access. */
  authorizationToken: z.string().trim().min(1).max(500),
  altText: z.string().max(1_000).default(""),
  caption: z.string().max(2_000).default(""),
  /** Optional: the authorized access. Any other value is refused. */
  accessPolicy: z.enum(["public", "private"]).optional(),
});
export const learnerCommunityMediaFinalizeBodySchema = z.object({
  uploadId: z.string().trim().min(1).max(255),
  altText: z.string().max(1_000).default(""),
  caption: z.string().max(2_000).default(""),
});
export const learnerCommunityMediaAuthorizationBodySchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(200),
  byteSize: z.number().int().positive().max(100_000_000),
  accessPolicy: z.enum(["public", "private"]).default("private"),
});
// Type and size are checked by the API so a rejection names its reason.
export const learnerAvatarMediaAuthorizationBodySchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(200),
  byteSize: z.number().int().positive(),
});
export const learnerAvatarMediaFinalizeBodySchema = z.object({
  uploadId: z.string().trim().min(1).max(255),
  altText: z.string().max(1_000).default(""),
  caption: z.string().max(2_000).default(""),
});
export const learnerCommunityMediaListQuerySchema = z.object({
  search: z.string().max(200).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export const searchUnsplashQuerySchema = z.object({
  q: z.string().max(200).optional(),
});
export const unsplashPhotoSchema = z.object({
  id: z.string(),
  url: z.string().url(),
  thumbUrl: z.string().url(),
  alt: z.string().optional(),
  photographer: z.string().optional(),
});
export const searchUnsplashResponseSchema = z.object({
  configured: z.boolean(),
  items: z.array(unsplashPhotoSchema),
});
export const updateMediaBodySchema = z.object({
  altText: z.string().max(1_000).optional(),
  caption: z.string().max(2_000).optional(),
  accessPolicy: z.enum(["public", "private"]).optional(),
});
const ssoConnectionPathParams = z.object({ connectionId: z.string().min(1).max(64) });

export const ssoConnectionStatusSchema = z.enum([
  "draft",
  "active",
  "suspended",
  "disabled",
]);
export const ssoEnforcementSchema = z.enum(["optional", "required_for_domains"]);
export const ssoDomainSchema = z.object({
  domain: z.string(),
  verified: z.boolean(),
  verifiedAt: z.string().nullable(),
  /** The TXT record to publish; the value is the bare token. */
  verificationRecord: z.object({
    type: z.literal("TXT"),
    name: z.string(),
    value: z.string(),
  }),
  /** Weekly re-checks in a row that found no record. Three clear the verification. */
  consecutiveCheckFailures: z.number().int(),
  lastCheckedAt: z.string().nullable(),
});
/** An SSO connection. Never includes OIDC secrets or test-sign-in attributes. */
export const ssoConnectionSchema = z.object({
  id: z.string(),
  protocol: z.enum(["saml", "oidc"]),
  status: ssoConnectionStatusSchema,
  displayName: z.string(),
  enforcement: ssoEnforcementSchema,
  /** True while a draft that was changed after being on still requires SSO for its verified domains. */
  enforcementHeld: z.boolean(),
  maxSessionMinutes: z.number().int().nullable(),
  idpEntityId: z.string().nullable(),
  idpSsoUrl: z.string().nullable(),
  idpCertificates: z.array(z.string()),
  subjectAttribute: z.string().nullable(),
  /** Values to enter at the identity provider. */
  serviceProvider: z.object({
    entityId: z.string(),
    acsUrl: z.string(),
    metadataUrl: z.string(),
  }),
  domains: z.array(ssoDomainSchema),
  testedAt: z.string().nullable(),
  /** True when the last successful test ran against the current settings. */
  testedCurrentConfiguration: z.boolean(),
  /** Whether the school's plan lets it activate the connection. */
  planAvailable: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const ssoSettingsFields = {
  displayName: z.string().trim().min(1).max(100),
  /** IdP metadata XML, pasted; fills the entity ID, SSO URL and certificates. */
  metadataXml: z.string().max(524_288),
  idpEntityId: z.string().trim().min(1).max(2048),
  idpSsoUrl: z.string().trim().min(1).max(2048),
  idpCertificates: z.array(z.string().min(1).max(16_384)).max(5),
  subjectAttribute: z.string().trim().min(1).max(512).nullable(),
  enforcement: ssoEnforcementSchema,
  maxSessionMinutes: z.number().int().min(5).max(525_600).nullable(),
};
export const createSsoConnectionBodySchema = z
  .object({
    ...ssoSettingsFields,
    protocol: z.literal("saml").optional(),
  })
  .partial()
  .required({ displayName: true })
  .strict();
export const updateSsoConnectionBodySchema = z
  .object(ssoSettingsFields)
  .partial()
  .strict();
export const addSsoDomainBodySchema = z
  .object({ domain: z.string().trim().min(3).max(253) })
  .strict();
export const startSsoConnectionTestBodySchema = z
  .object({ returnUrl: z.string().url().max(1000) })
  .strict();
export const ssoConnectionTestResultSchema = z.object({
  ok: z.boolean(),
  /** A reason code when the test sign-in failed. */
  reason: z.string().nullable(),
  issuer: z.string().nullable(),
  subject: z.string().nullable(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  emailDomainVerified: z.boolean().nullable(),
  attributes: z.record(z.array(z.string())),
  expiresAt: z.string(),
});
export const schoolLoginMethodSchema = z.enum(["email", "google"]);
export const schoolLoginMethodsSchema = z.object({
  /** The methods the school turned on. SSO is on exactly when it has an active connection. */
  loginMethods: z.array(schoolLoginMethodSchema),
  googleAvailable: z.boolean(),
  sso: z.object({
    active: z.boolean(),
    displayName: z.string().nullable(),
    planAvailable: z.boolean(),
  }),
  /** What learners can use right now. */
  usable: z.array(z.enum(["email", "google", "sso"])),
});
export const updateSchoolLoginMethodsBodySchema = z
  .object({ loginMethods: z.array(schoolLoginMethodSchema).max(2) })
  .strict();
export const mediaReferenceSchema = z.object({
  resourceType: mediaResourceTypeSchema,
  resourceId: z.string().trim().min(1).max(255),
  parentResourceId: z.string().trim().min(1).max(255).nullable().optional(),
});
export const createSchoolHostResponseSchema = z.object({
  host: schoolHostSchema,
  verification: z.object({
    method: z.literal("dns_txt"),
    name: z.string(),
    value: z.string(),
  }),
});
/** API key metadata. Never includes the secret or its digest. */
export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** `cl_live_<publicId>`; the secret part is never returned after creation. */
  prefix: z.string(),
  permissions: z.array(z.enum(COURSELIT_PERMISSIONS)),
  createdBy: z.object({ name: z.string(), email: z.string() }).nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  expired: z.boolean(),
});
export const createApiKeyBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  permissions: z
    .array(z.enum(COURSELIT_PERMISSIONS))
    .min(1)
    .max(COURSELIT_PERMISSIONS.length),
  expiresAt: z.string().datetime({ offset: true }).optional(),
});
export const createApiKeyResponseSchema = apiKeySchema.extend({
  /** The full key. Returned exactly once, at creation. */
  key: z.string(),
});
export const listApiKeysResponseSchema = z.object({
  items: z.array(apiKeySchema),
});
export const invitationSchema = z.object({
  ok: z.literal(true),
  id: z.string(),
  token: z.string().optional(),
});
export const schoolTeamMemberSchema = z.object({
  id: z.string(),
  membershipId: z.string().optional(),
  schoolAccountId: z.string().optional(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  isOwner: z.boolean(),
  permissions: z.array(z.string()),
  effectivePermissions: z.array(z.string()).optional(),
  presetId: z.string().nullable().optional(),
  version: z.number().int().optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});
export const schoolTeamInvitationSchema = z.object({
  invitationId: z.string(),
  email: z.string(),
  permissions: z.array(z.string()),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export const schoolTeamViewerSchema = schoolTeamMemberSchema;
export const teamInvitationSecretBodySchema = z.object({
  invitationId: z.string().min(1),
  token: z.string().min(1),
});
export const teamInvitationPreviewSchema = z.object({
  invitationId: z.string(),
  schoolName: z.string(),
  inviterName: z.string().nullable(),
  expiresAt: z.string(),
  permissions: z.array(z.string()),
  email: z.string(),
});

/**
 * Lesson types (docs/lesson-pages.md, section 7). Course products take
 * `page` and `scorm`; download products take `file` only.
 */
export const LESSON_TYPES = ["page", "scorm", "file"] as const;
export const lessonTypeSchema = z.enum(LESSON_TYPES);
export type LessonType = z.infer<typeof lessonTypeSchema>;

/** A lesson in a list: neither content form. */
export const lessonSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  type: lessonTypeSchema,
  /** The uploaded file of a `scorm` or `file` lesson; pages reference media in their blocks. */
  mediaId: z.string().nullable(),
  sectionId: z.string().nullable(),
  position: z.number().int(),
  status: z.enum(["draft", "published"]),
  requiresEnrollment: z.boolean(),
  /**
   * Increases with every change to the content authors edit (the draft, or
   * the published content without one); send it back as `expectedContentVersion`.
   */
  contentVersion: z.number().int().positive(),
  /**
   * A page has saved edits learners don't see yet. Content writes go to a
   * draft; `publishLessonContent` (or making the lesson live) publishes it.
   */
  hasUnpublishedChanges: z.boolean(),
  /** When the content learners read was last replaced (created or published). */
  contentPublishedAt: z.string().nullable(),
  dripDelaySeconds: z.number().int().nonnegative().nullable(),
  dripAt: z.string().nullable(),
  availableAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
});

/**
 * One lesson as its authors read and write it: the page as Tiptap JSON
 * (`content`) and as Markdown (`markdown`, null for SCORM and file lessons).
 * For a page this is its draft when it has one, else the published content.
 * Both hold the quiz's correct answers, so they never reach learners.
 */
export const lessonSchema = lessonSummarySchema.extend({
  content: z.record(z.string(), z.unknown()),
  markdown: z.string().nullable(),
});

/**
 * Lesson content as learners, the public and previews receive it: a page
 * whose Quiz blocks were rebuilt without answers. No object in it may carry
 * a `correct` key, so a missed strip fails response validation instead of
 * leaking answers (L1). There is no Markdown form for learners.
 */
export const learnerLessonContentSchema = z
  .record(z.string(), z.unknown())
  .refine((content) => !containsQuizAnswers(content), {
    message: "learner lesson content must not contain answers",
  });

export const learnerLessonSchema = lessonSummarySchema
  .omit({ contentVersion: true, hasUnpublishedChanges: true, contentPublishedAt: true })
  .extend({ content: learnerLessonContentSchema.nullable() });

const formatAttributeSchema = z.object({
  name: z.string(),
  prop: z.string().optional(),
  type: z.string().optional(),
  default: z.unknown(),
  required: z.boolean(),
  description: z.string(),
});
type FormatBlock = {
  name: string;
  tag?: string;
  summary: string;
  example: string;
  content?: string;
  attributes: z.infer<typeof formatAttributeSchema>[];
  children?: FormatBlock[];
  unavailable?: string;
};
const formatBlockSchema: z.ZodType<FormatBlock> = z.lazy(() =>
  z.object({
    name: z.string(),
    tag: z.string().optional(),
    summary: z.string(),
    example: z.string(),
    content: z.string().optional(),
    attributes: z.array(formatAttributeSchema),
    children: z.array(formatBlockSchema).optional(),
    /** Why the block may not be added now (`trial`, `plan_required`); absent when it may. */
    unavailable: z.string().optional(),
  }),
);

/** What a lesson page may hold, for API and MCP clients writing Markdown. */
export const lessonContentFormatSchema = z.object({
  markdown: z.object({
    syntax: z.string(),
    marks: z.array(z.string()),
    nodes: z.array(z.string()),
    headingLevels: z.array(z.number().int()),
  }),
  blocks: z.array(formatBlockSchema),
  limits: z.object({
    bytes: z.number().int(),
    nodes: z.number().int(),
    depth: z.number().int(),
  }),
});
export type LessonContentFormat = z.infer<typeof lessonContentFormatSchema>;

export const sectionSchema = z.object({
  id: z.string(),
  title: z.string(),
  position: z.number().int(),
  dripEnabled: z.boolean(),
  dripType: z.enum(["relative-date", "exact-date"]).nullable(),
  dripDelaySeconds: z.number().int().nonnegative().nullable(),
  dripAt: z.string().nullable(),
  /** Learners get a notification and email when the section unlocks for them. */
  dripEmailEnabled: z.boolean(),
});

export const productDetailSchema = productSchema.extend({
  enrolled: z.boolean(),
  /**
   * Whether an active community plan includes the product (all products, or
   * this one by name). Such a product can go live without a plan of its own.
   */
  includedInCommunityPlan: z.boolean(),
  sections: z.array(sectionSchema),
  lessons: z.array(lessonSummarySchema),
});

/** The product as learners, the public and previews read it. */
export const learnerProductDetailSchema = productSchema.extend({
  enrolled: z.boolean(),
  sections: z.array(sectionSchema),
  lessons: z.array(learnerLessonSchema),
});

/** A version of a lesson's video or audio made after upload; `url` is set once `ready`. */
export const lessonMediaDerivativeSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed"]),
  url: z.string().url().optional(),
  /** Captions only: the spoken language, as an ISO 639-1 code. */
  language: z.string().optional(),
});

export const learnerLessonMediaSchema = z.object({
  id: z.string(),
  /** The type of the lesson that uses the media. */
  lessonType: lessonTypeSchema,
  url: z.string().url(),
  thumbnailUrl: z.string().url().nullable(),
  fileName: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().positive(),
  /**
   * For video and audio: the HLS stream, the MP4 optimized for the web and
   * WebVTT captions, as far as they are made. Private files' URLs expire,
   * like `url`.
   */
  derivatives: z
    .object({
      hls: lessonMediaDerivativeSchema.optional(),
      mp4: lessonMediaDerivativeSchema.optional(),
      captions: lessonMediaDerivativeSchema.optional(),
    })
    .optional(),
});

export const scormRuntimeStateSchema = z.record(z.string(), z.unknown());
export const scormRuntimeUpdateBodySchema = z.union([
  z.object({
    updates: z
      .record(z.string().min(1).max(255), z.string().max(SCORM_VALUE_MAX_LENGTH))
      .refine(
        (updates) =>
          Object.keys(updates).length > 0 && Object.keys(updates).length <= SCORM_MAX_UPDATES,
      ),
  }),
  z.object({
    element: z.string().min(1).max(255),
    value: z.string().max(SCORM_VALUE_MAX_LENGTH),
  }),
]);
export const scormPackageInfoSchema = z.object({
  version: z.enum(["1.2", "2004"]),
  title: z.string(),
  entryPoint: z.string(),
  scoCount: z.number().int().positive(),
  fileCount: z.number().int().positive(),
  objectives: z.array(z.string()),
});
export const processScormPackageBodySchema = z.object({
  mediaId: z.string().min(1),
});
export { evaluateQuizBodySchema, quizAttemptSchema, quizEvaluationSchema };

/** A link on a learner's profile: a label and an http(s) URL. */
export const profileLinkSchema = z.object({
  label: z.string().trim().min(1).max(60),
  url: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(isProfileLinkUrl, { message: "Links must start with http:// or https://" }),
});
export type ProfileLink = z.infer<typeof profileLinkSchema>;

/**
 * A field the community's owner adds to member profiles: free text, or one
 * choice from a list. Members fill it in if they want to.
 */
export const communityProfileFieldSchema = z.object({
  id: z.string(),
  label: z.string(),
  type: z.enum(["text", "select"]),
  /** The choices of a `select` field; empty for `text`. */
  options: z.array(z.string()),
});
export type CommunityProfileField = z.infer<typeof communityProfileFieldSchema>;

export const communityProfileFieldInputSchema = z
  .object({
    /** Keep an existing field's id so members' answers stay with it. */
    id: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,40}$/)
      .optional(),
    label: z.string().trim().min(1).max(80),
    type: z.enum(["text", "select"]),
    options: z
      .array(z.string().trim().min(1).max(80))
      .max(COMMUNITY_PROFILE_FIELD_OPTIONS_MAX)
      .default([]),
  })
  .superRefine((field, ctx) => {
    if (field.type === "select" && field.options.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: "A choice field needs at least one option",
      });
    }
    const lower = field.options.map((option) => option.toLowerCase());
    if (new Set(lower).size !== lower.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: "Options must be unique",
      });
    }
  });

/** A community's member directory and profile fields, for its team. */
export const communityDirectorySettingsSchema = z.object({
  communityId: z.string(),
  /** Members see the directory only while this is on. Off by default. */
  enabled: z.boolean(),
  /**
   * Whether members may filter the directory by plan. The school's team
   * always can; members can't unless this is on, since a plan can reveal what
   * someone pays.
   */
  membersCanFilterByPlan: z.boolean(),
  profileFields: z.array(communityProfileFieldSchema),
});

export const updateCommunityDirectorySettingsBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    membersCanFilterByPlan: z.boolean().optional(),
    /** Replaces the whole list; a field left out is removed. */
    profileFields: z
      .array(communityProfileFieldInputSchema)
      .max(COMMUNITY_PROFILE_FIELDS_MAX)
      .optional(),
  })
  .superRefine((body, ctx) => {
    const labels = (body.profileFields ?? []).map((field) => field.label.toLowerCase());
    if (new Set(labels).size !== labels.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["profileFields"],
        message: "Field labels must be unique",
      });
    }
    const ids = (body.profileFields ?? []).flatMap((field) =>
      field.id ? [field.id] : [],
    );
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["profileFields"],
        message: "Field ids must be unique",
      });
    }
  });

/** One answer to a community profile field, as a profile shows it. */
export const communityProfileFieldValueSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.string(),
});

/**
 * A person in a community's member directory. Only what the member put on
 * their profile is here: never an email address or anything about payments.
 */
export const communityDirectoryMemberSchema = z.object({
  /** The member's profile id, for `getLearnerCommunityMember`. */
  id: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  headline: z.string(),
  location: z.string(),
  role: z.enum(["member", "moderator", "owner"]),
  /** A member of the school's team. */
  team: z.boolean(),
  /** When they joined the community. */
  memberSince: z.string(),
});

/** A member's full profile in a community. */
export const communityMemberProfileSchema = communityDirectoryMemberSchema.extend({
  bio: z.string(),
  links: z.array(profileLinkSchema),
  customFields: z.array(communityProfileFieldValueSchema),
  /** Their latest posts in spaces the viewer can open. */
  recentPosts: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      spaceId: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  /**
   * Whether the viewer may send them a direct message (`startLearnerConversation`).
   * Set for learner viewers; false for themselves.
   */
  canMessage: z.boolean().optional(),
});

export const communityDirectoryQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(24),
  /** Matches the name or headline. */
  search: z.string().trim().max(200).optional(),
  /** Members who can open this space. */
  spaceId: z.string().optional(),
  /** Members on this plan; only when the viewer may filter by plan. */
  planId: z.string().optional(),
});

export const communityDirectorySchema = z.object({
  items: z.array(communityDirectoryMemberSchema),
  nextCursor: z.string().nullable(),
  filters: z.object({
    /** The community spaces the viewer can open. */
    spaces: z.array(z.object({ id: z.string(), name: z.string() })),
    /** The community's plans; empty unless the viewer may filter by plan. */
    plans: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
});

/** The signed-in learner's own settings in a community's directory. */
export const learnerCommunityProfileSchema = z.object({
  communityId: z.string(),
  /** Whether the community's directory is on. */
  directoryEnabled: z.boolean(),
  /** Whether points, the leaderboard, streaks and challenges are on. */
  gamificationEnabled: z.boolean(),
  /** The learner chose to show in the member directory. Off by default. */
  showInDirectory: z.boolean(),
  /** Team members show in the directory whenever it is on. */
  alwaysShown: z.boolean(),
  fields: z.array(communityProfileFieldSchema),
  /** Field id to the learner's answer. */
  customFields: z.record(z.string(), z.string()),
});

export const updateLearnerCommunityProfileBodySchema = z.object({
  showInDirectory: z.boolean().optional(),
  /** Field id to answer; an empty answer clears it. Replaces all answers. */
  customFields: z
    .record(z.string(), z.string().trim().max(COMMUNITY_PROFILE_FIELD_VALUE_MAX))
    .optional(),
});

/** The community's welcome flow settings, as its owner sets them. */
export const communityWelcomeSettingsSchema = z.object({
  communityId: z.string(),
  /**
   * Shown once in the app on a new member's first visit and emailed to them
   * when they join. Plain text; blank lines separate paragraphs. Empty sends
   * and shows nothing.
   */
  message: z.string(),
  /** Whether new members see the getting-started checklist on Home. */
  checklistEnabled: z.boolean(),
});

export const updateCommunityWelcomeSettingsBodySchema = z.object({
  message: z.string().max(COMMUNITY_WELCOME_MESSAGE_MAX).optional(),
  checklistEnabled: z.boolean().optional(),
});

export const directMessagePolicySchema = z.enum(DIRECT_MESSAGE_POLICIES);

/** The community's direct message settings, as its owner sets them. */
export const communityMessagingSettingsSchema = z.object({
  communityId: z.string(),
  /** Members can message each other privately only while this is on. Off by default. */
  enabled: z.boolean(),
  /**
   * Who members may start a conversation with: `everyone` in the community,
   * or only the school's `team`. The team may message anyone.
   */
  whoCanMessage: directMessagePolicySchema,
});

export const updateCommunityMessagingSettingsBodySchema = z.object({
  enabled: z.boolean().optional(),
  whoCanMessage: directMessagePolicySchema.optional(),
});

export const directMessageCannotSendReasonSchema = z.enum(
  DIRECT_MESSAGE_CANNOT_SEND_REASONS,
);

/** The other person in a direct conversation, as the viewer sees them. */
export const learnerConversationMemberSchema = z.object({
  /** Their profile id (a school account's public id). */
  id: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  /** A member of the school's team. */
  team: z.boolean(),
  /** Whether the viewer may open their directory profile. */
  profileVisible: z.boolean(),
});

/** A private conversation between the viewer and one other person. */
export const learnerConversationSchema = z.object({
  id: z.string(),
  member: learnerConversationMemberSchema,
  lastMessage: z
    .object({
      /** The message's text on one line, shortened. */
      preview: z.string(),
      fromMe: z.boolean(),
      createdAt: z.string(),
    })
    .nullable(),
  /** Messages from the other person the viewer hasn't opened yet. */
  unreadCount: z.number().int(),
  canSend: z.boolean(),
  cannotSendReason: directMessageCannotSendReasonSchema.nullable(),
  /** The viewer blocked the other person. */
  blockedByMe: z.boolean(),
  lastMessageAt: z.string().nullable(),
  createdAt: z.string(),
});

export const learnerConversationListQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const startLearnerConversationBodySchema = z.object({
  /** The profile id of the person to message. */
  memberId: z.string().trim().min(1).max(100),
});

/** A message in a direct conversation. */
export const learnerDirectMessageSchema = z.object({
  id: z.string(),
  fromMe: z.boolean(),
  /** Rich text (the editor's JSON document) or plain text; empty once removed. */
  content: z.string(),
  /** A moderator removed it after it was reported. */
  removed: z.boolean(),
  createdAt: z.string(),
});

export const learnerDirectMessageListQuerySchema = z.object({
  /** Older messages than this page's last one. */
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const sendLearnerDirectMessageBodySchema = z.object({
  content: z.string().trim().min(1).max(COMMUNITY_CONTENT_MAX_LENGTH),
});

export const reportLearnerDirectMessageBodySchema = z.object({
  reason: z.string().trim().min(1).max(2_000),
});

/** What the signed-in member still has to see or do to get started. */
export const learnerCommunityWelcomeSchema = z.object({
  communityId: z.string(),
  communityName: z.string(),
  /** The owner's welcome message; empty when there is none. */
  message: z.string(),
  /** The member already closed the welcome message. */
  messageSeen: z.boolean(),
  /** The owner turned the getting-started checklist on. */
  checklistEnabled: z.boolean(),
  /** The member dismissed the checklist (and the profile prompt). */
  checklistDismissed: z.boolean(),
  /** Which getting-started steps the member has done. */
  steps: z.object({
    completeProfile: z.boolean(),
    introduceYourself: z.boolean(),
    firstComment: z.boolean(),
  }),
});

export const updateLearnerCommunityWelcomeBodySchema = z.object({
  messageSeen: z.literal(true).optional(),
  checklistDismissed: z.literal(true).optional(),
});

/** How many points each kind of activity is worth in a community. */
export const communityPointValuesSchema = z.object({
  post: z.number().int(),
  comment: z.number().int(),
  reactionReceived: z.number().int(),
  pollVote: z.number().int(),
  eventRsvp: z.number().int(),
});

const pointValueInput = z.number().int().min(0).max(COMMUNITY_POINTS_MAX);

/** The community's gamification settings, as its owner sets them. */
export const communityGamificationSettingsSchema = z.object({
  communityId: z.string(),
  /** Points, leaderboards, streaks and challenges; off until the owner turns them on. */
  enabled: z.boolean(),
  points: communityPointValuesSchema,
  /** The most points a member gets from reactions to their content in one day. */
  reactionPointsDailyCap: z.number().int(),
});

export const updateCommunityGamificationSettingsBodySchema = z.object({
  enabled: z.boolean().optional(),
  points: z
    .object({
      post: pointValueInput.optional(),
      comment: pointValueInput.optional(),
      reactionReceived: pointValueInput.optional(),
      pollVote: pointValueInput.optional(),
      eventRsvp: pointValueInput.optional(),
    })
    .optional(),
  reactionPointsDailyCap: z.number().int().min(0).max(REACTION_POINTS_DAILY_CAP_MAX).optional(),
});

export const communityLeaderboardPeriodSchema = z.enum(COMMUNITY_LEADERBOARD_PERIODS);

export const communityLeaderboardQuerySchema = z.object({
  period: communityLeaderboardPeriodSchema.default("week"),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

/** A member on a leaderboard. */
export const communityLeaderboardMemberSchema = z.object({
  id: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
});

/** The community's leaderboard as the school's team sees it, with every member named. */
export const communityLeaderboardSchema = z.object({
  period: communityLeaderboardPeriodSchema,
  /** The first day (in the school's time zone) the period counts; null for all time. */
  since: z.string().nullable(),
  items: z.array(
    z.object({
      rank: z.number().int(),
      points: z.number().int(),
      member: communityLeaderboardMemberSchema,
    }),
  ),
});

/** A leaderboard entry as members see it. */
export const learnerLeaderboardEntrySchema = z.object({
  rank: z.number().int(),
  points: z.number().int(),
  /**
   * Null for a member who doesn't show in the member directory: they keep
   * their place but appear as a hidden member.
   */
  member: communityLeaderboardMemberSchema.nullable(),
  /** The entry is the viewer's own. */
  isViewer: z.boolean(),
});

export const learnerLeaderboardSchema = z.object({
  period: communityLeaderboardPeriodSchema,
  since: z.string().nullable(),
  items: z.array(learnerLeaderboardEntrySchema),
  /** The viewer's own place; rank is null until they have points in the period. */
  viewer: z.object({ rank: z.number().int().nullable(), points: z.number().int() }),
});

export const communityChallengeGoalSchema = z.enum(COMMUNITY_CHALLENGE_GOALS);
export const communityChallengeStatusSchema = z.enum(["upcoming", "active", "ended"]);

/** A time-boxed community challenge, as the school's team sees it. */
export const communityChallengeSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  /** Whether it counts posts or comments (replies included). */
  goal: communityChallengeGoalSchema,
  /** How many posts or comments complete it. */
  goalCount: z.number().int(),
  /** The space whose posts or comments count; null for any space. */
  spaceId: z.string().nullable(),
  spaceName: z.string().nullable(),
  /** Points awarded on completion, while gamification is on. */
  bonusPoints: z.number().int(),
  status: communityChallengeStatusSchema,
  participants: z.number().int(),
  completions: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const challengeFields = {
  title: z.string().trim().min(1).max(CHALLENGE_TITLE_MAX),
  description: z.string().max(CHALLENGE_DESCRIPTION_MAX),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  goal: communityChallengeGoalSchema,
  goalCount: z.number().int().min(1).max(CHALLENGE_GOAL_MAX),
  spaceId: z.string().trim().min(1).max(100).nullable(),
  bonusPoints: z.number().int().min(0).max(CHALLENGE_BONUS_POINTS_MAX),
};

export const createCommunityChallengeBodySchema = z.object({
  ...challengeFields,
  description: challengeFields.description.default(""),
  spaceId: challengeFields.spaceId.optional(),
  bonusPoints: challengeFields.bonusPoints.default(0),
});

export const updateCommunityChallengeBodySchema = z.object({
  title: challengeFields.title.optional(),
  description: challengeFields.description.optional(),
  startsAt: challengeFields.startsAt.optional(),
  endsAt: challengeFields.endsAt.optional(),
  goal: challengeFields.goal.optional(),
  goalCount: challengeFields.goalCount.optional(),
  spaceId: challengeFields.spaceId.optional(),
  bonusPoints: challengeFields.bonusPoints.optional(),
});

/** A challenge as a member sees it, with their own progress. */
export const learnerCommunityChallengeSchema = communityChallengeSchema
  .omit({ completions: true, createdAt: true, updatedAt: true })
  .extend({
    joined: z.boolean(),
    /** The member's posts or comments that count so far (from the start). */
    progress: z.number().int(),
    completedAt: z.string().nullable(),
  });

/** The signed-in member's points, streak and the community's challenges. */
export const learnerCommunityGamificationSchema = z.object({
  communityId: z.string(),
  /** Off: the community shows no points, leaderboards, streaks or challenges. */
  enabled: z.boolean(),
  pointValues: communityPointValuesSchema,
  reactionPointsDailyCap: z.number().int(),
  points: z.object({
    week: z.number().int(),
    month: z.number().int(),
    allTime: z.number().int(),
  }),
  /** The member's place on this week's leaderboard; null without points this week. */
  weekRank: z.number().int().nullable(),
  streak: z.object({
    current: z.number().int(),
    longest: z.number().int(),
    activeToday: z.boolean(),
  }),
  /** The top members this week. */
  topThisWeek: z.array(learnerLeaderboardEntrySchema),
  /** Challenges running now or starting later, soonest ending first. */
  challenges: z.array(learnerCommunityChallengeSchema),
});

/** A member's profile as the school's team sees it in the member list. */
export const adminCommunityMemberProfileSchema = z.object({
  headline: z.string(),
  location: z.string(),
  bio: z.string(),
  links: z.array(profileLinkSchema),
  showInDirectory: z.boolean(),
  customFields: z.array(communityProfileFieldValueSchema),
});

export const communityActorSchema = z.object({
  id: z.string(),
  kind: z.enum(["learner", "admin"]),
  name: z.string(),
  email: z.string().email().nullable(),
  imageUrl: z.string().nullable(),
  /** The person's community profile id (see `getLearnerCommunityMember`). */
  profileId: z.string().optional(),
});

export const communityMembershipSchema = z.object({
  id: z.string(),
  communityId: z.string(),
  learnerId: z.string().nullable(),
  adminUserId: z.string().nullable(),
  member: communityActorSchema.nullable(),
  status: z.enum([
    "active",
    "payment_failed",
    "expired",
    "pending",
    "rejected",
    "paused",
    /** Banned, or suspended until `bannedUntil` (issue #1046). */
    "banned",
  ]),
  role: z.enum(["member", "moderator", "owner"]),
  joiningReason: z.string(),
  rejectionReason: z.string().nullable(),
  paymentPlanId: z.string().nullable(),
  /** A banned membership's end: null for a ban, a time for a suspension. */
  bannedUntil: z.string().nullable(),
  /** Muted: the member reads the community but can't post, comment or react. */
  muted: z.boolean(),
  /** When the mute ends on its own; null for one that lasts until lifted. */
  mutedUntil: z.string().nullable(),
  /** Admin member list only: the provider subscription and how it's paid. */
  subscriptionId: z.string().nullable().optional(),
  subscriptionMethod: z.string().nullable().optional(),
  /**
   * A join request that has already paid (the admin member list, and the
   * learner's own pending request). Rejecting or withdrawing it refunds the
   * payment.
   */
  paymentReceived: z.boolean().optional(),
  /**
   * A join request on a paid plan whose payment never arrived (the admin
   * member list, and the learner's own pending request). It can't be approved
   * (`payment_not_received`) until it is paid. A discount code that takes the
   * whole payment off leaves nothing to wait for.
   */
  awaitingPayment: z.boolean().optional(),
  /**
   * Admin member list only: when the member was last seen, the later of their
   * last sign-in to the school and their latest post or comment here.
   */
  lastSeenAt: z.string().nullable().optional(),
  /** Admin member list only: the member's posts in this community. */
  postsCount: z.number().int().nonnegative().optional(),
  /**
   * Admin member list only: what the member has paid for this community, net
   * of refunds, one entry per currency.
   */
  totalPaid: z
    .array(z.object({ currency: z.string(), amountMinor: z.number().int() }))
    .optional(),
  /** Admin member list only: the member's community profile. */
  profile: adminCommunityMemberProfileSchema.optional(),
  /**
   * Admin member list only: the free trial behind the membership, as on a
   * product customer. `trialing` only while the membership is active.
   */
  trialing: z.boolean().optional(),
  trialEndsAt: z.string().nullable().optional(),
  trialConvertedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const communitySchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  banner: z.string(),
  autoAcceptMembers: z.boolean(),
  joiningReasonText: z.string(),
  enabled: z.boolean(),
  featuredImage: mediaRefSchema.nullable(),
  membersCount: z.number().int().nonnegative(),
  postsCount: z.number().int().nonnegative(),
  deletedAt: z.string().nullable(),
  membership: communityMembershipSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/**
 * A community the learner belongs to, with the billing that is still running
 * for it. `billing` is null for free and one-time memberships.
 */
export const learnerCommunityMembershipSchema = communitySchema.extend({
  billing: z
    .object({
      kind: z.enum(["subscription", "installment"]),
      planName: z.string(),
      /** When the current paid period ends, if the provider has said. */
      currentPeriodEnd: z.string().nullable(),
      /**
       * Set once the learner has left a subscription community: renewal is
       * stopped and the membership ends at this time.
       */
      accessEndsAt: z.string().nullable(),
      /** The subscription's free trial, if it had one. */
      ...subscriptionTrialFields,
    })
    .nullable(),
  /** False for a member of the school's team, who stays in the community. */
  canLeave: z.boolean(),
});

export const publicCommunityListItemSchema = communitySchema.extend({
  currency: z.string(),
  priceMinor: z.number().int().nonnegative().nullable(),
});


export const updateCommunityBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  description: z.string().max(20_000).optional(),
  banner: z.string().max(20_000).optional(),
  autoAcceptMembers: z.boolean().optional(),
  joiningReasonText: z.string().max(500).optional(),
  enabled: z.boolean().optional(),
  featuredImage: mediaRefSchema.nullable().optional(),
});

export const communityMediaSchema = z.object({
  id: z.string(),
  type: z.enum(["image", "video", "pdf"]),
  title: z.string(),
  url: z.string().url(),
  thumbnailUrl: z.string().url().nullable(),
  fileName: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().positive(),
});

const communityMediaIdsSchema = z.array(z.string().min(1).max(255)).max(10).optional();

/** GIF URLs a community post may embed: HTTPS links on a GIPHY media host. */
const GIF_MEDIA_HOST = /^(?:[a-z0-9-]+\.)*giphy\.com$/i;
export function isAllowedGifUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && GIF_MEDIA_HOST.test(url.hostname);
}
/** An external GIF picked from GIF search. It never becomes a media-library item. */
export const communityGifUrlSchema = z
  .string()
  .max(2_000)
  .url()
  .refine(isAllowedGifUrl, { message: "Only GIPHY GIF links are allowed." });
const communityGifUrlsSchema = z.array(communityGifUrlSchema).max(10).optional();

/** A YouTube video link added to a post. Stored as its embed link, never as media. */
export const communityVideoUrlSchema = z
  .string()
  .max(2_000)
  .refine((value) => youtubeVideoId(value) !== null, {
    message: "Only YouTube video links are allowed.",
  });
const communityVideoUrlsSchema = z.array(communityVideoUrlSchema).max(10).optional();

const communityPollOptionsSchema = z
  .array(z.string().trim().min(1).max(COMMUNITY_POLL_OPTION_MAX_LENGTH))
  .min(COMMUNITY_POLL_MIN_OPTIONS)
  .max(COMMUNITY_POLL_MAX_OPTIONS)
  .refine(communityPollOptionsAreUnique, "Each option must be different.");

/**
 * A poll to put on a post. Without a question, members see the post's title
 * as the question. Without `endsAt`, it stays open until closed.
 */
export const communityPollInputSchema = z.object({
  question: z.string().trim().max(COMMUNITY_POLL_QUESTION_MAX_LENGTH).optional(),
  options: communityPollOptionsSchema,
  /** Whether a member may pick more than one option. */
  multipleChoice: z.boolean().optional(),
  /** When voting ends; must be in the future. */
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type CommunityPollInput = z.infer<typeof communityPollInputSchema>;

/**
 * A poll on a draft or scheduled post. It closes a number of days after it is
 * published (or stays open), so a weekly post gets a fresh poll every week.
 */
export const communityPostDraftPollSchema = z.object({
  question: z.string().trim().max(COMMUNITY_POLL_QUESTION_MAX_LENGTH).optional(),
  options: communityPollOptionsSchema,
  multipleChoice: z.boolean().optional(),
  durationDays: z
    .number()
    .int()
    .min(1)
    .max(COMMUNITY_POLL_MAX_DURATION_DAYS)
    .nullable()
    .optional(),
});
export type CommunityPostDraftPoll = z.infer<typeof communityPostDraftPollSchema>;

/**
 * A post's poll as the viewer sees it. Counts are null until the viewer may
 * see results (after voting or once closed; always for the author and
 * moderators). Who voted for what is never shown.
 */
export const communityPollSchema = z.object({
  /** Empty when the post's title is the question. */
  question: z.string(),
  multipleChoice: z.boolean(),
  endsAt: z.string().nullable(),
  /** Set when the author or a moderator closed it early. */
  closedAt: z.string().nullable(),
  /** Whether voting has ended, early or at `endsAt`. */
  closed: z.boolean(),
  options: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      votes: z.number().int().nonnegative().nullable(),
    }),
  ),
  /** How many people voted. */
  voters: z.number().int().nonnegative(),
  /** The options the viewer picked; empty if they haven't voted. */
  viewerOptionIds: z.array(z.string()),
  resultsVisible: z.boolean(),
  /** Whether the viewer may vote, or change their vote, now. */
  canVote: z.boolean(),
  /** Whether the viewer may close it: the author or a moderator, while it is open. */
  canClose: z.boolean(),
});
export type CommunityPoll = z.infer<typeof communityPollSchema>;

/** A member's vote: the options they pick. An empty list takes their vote back. */
export const voteCommunityPollBodySchema = z.object({
  optionIds: z.array(z.string().min(1).max(100)).max(COMMUNITY_POLL_MAX_OPTIONS),
});

export const learnerGifSearchQuerySchema = z.object({
  q: z.string().max(200).optional(),
});
export const gifSchema = z.object({
  id: z.string(),
  url: z.string().url(),
  previewUrl: z.string().url(),
  title: z.string(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
});
export const learnerGifSearchResponseSchema = z.object({
  /** False when no GIF provider key is set; clients should hide the GIF picker. */
  configured: z.boolean(),
  items: z.array(gifSchema),
});

export const communityReactionSchema = z.object({
  emoji: z.string(),
  count: z.number().int().nonnegative(),
  active: z.boolean(),
});

/** A member @mentioned in a post or comment, as the reader sees them. */
export const communityMentionSchema = z.object({
  /** The member's profile id (see `getLearnerCommunityMember`). */
  id: z.string(),
  /** Their current display name. */
  name: z.string(),
  /** Whether the reader may open their profile in the member directory. */
  profileVisible: z.boolean(),
});

/** Someone the @ picker suggests: never an email address. */
export const mentionSuggestionSchema = z.object({
  id: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
});

export const mentionSuggestionsQuerySchema = z.object({
  /** The start of a name, or of a word in it. Empty lists people by name. */
  search: z.string().trim().max(100).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MENTION_SUGGESTIONS_LIMIT)
    .default(MENTION_SUGGESTIONS_LIMIT),
});

export const mentionSuggestionsSchema = z.object({
  items: z.array(mentionSuggestionSchema),
});

export const communityPostSchema = z.object({
  id: z.string(),
  communityId: z.string(),
  authorId: z.string().nullable(),
  authorKind: z.enum(["learner", "admin"]).nullable(),
  author: communityActorSchema.nullable(),
  title: z.string(),
  content: z.string(),
  /** The space the post is in. */
  spaceId: z.string().nullable(),
  media: z.array(communityMediaSchema),
  gifUrls: z.array(z.string().url()),
  /** YouTube embed links. */
  videoUrls: z.array(z.string().url()),
  /** The post's poll, if it has one. */
  poll: communityPollSchema.nullable(),
  /** Members @mentioned in the content, with their current names. */
  mentions: z.array(communityMentionSchema),
  reactions: z.array(communityReactionSchema),
  commentsCount: z.number().int().nonnegative(),
  subscribed: z.boolean(),
  pinned: z.boolean(),
  /** Whether a moderator turned comments off: existing comments stay, new ones are rejected. */
  commentsLocked: z.boolean(),
  /** When the author last changed it; null if never edited. */
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const learnerFeedPostSchema = communityPostSchema.extend({
  community: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
  }),
  space: z
    .object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      description: z.string(),
      logo: z.string(),
      featuredImage: mediaRefSchema.nullable(),
    })
    .optional(),
  /** Set on a single space post: whether the viewer may remove others' posts and comments there. */
  canModerate: z.boolean().optional(),
  /** Whether the viewer saved it to read later; set on posts in the spaces they can open. */
  saved: z.boolean().optional(),
});

/** A post the learner saved, with when they saved it. */
export const learnerSavedPostSchema = learnerFeedPostSchema.extend({
  savedAt: z.string(),
});

/** Why a post is in search results: its own title or body, or one of its comments. */
export const communitySearchMatchSchema = z.object({
  kind: z.enum(["post", "comment"]),
  /** The matching comment or reply; null when the post itself matches. */
  commentId: z.string().nullable(),
  /** Who wrote the matching comment; null for a post match (see the post's author). */
  commentAuthor: communityActorSchema.nullable(),
  /** Plain text around the first matching word. */
  snippet: z.string(),
  /** When the matching post or comment was written. */
  createdAt: z.string(),
});

/** A post in the admin list; `match` is set when the list was searched. */
export const communityPostListItemSchema = communityPostSchema.extend({
  match: communitySearchMatchSchema.optional(),
});

/** A post in the learner feed, with what is new to the viewer since their last visit. */
export const learnerFeedItemSchema = learnerFeedPostSchema.extend({
  /** When it was posted or last commented on. */
  lastActivityAt: z.string(),
  /** Posted by someone else after the viewer's last visit to this feed. */
  isNew: z.boolean(),
  /** Comments and replies by others after the viewer's last visit to this feed. */
  newCommentsCount: z.number().int().nonnegative(),
});

export const learnerFeedSearchResultSchema = learnerFeedPostSchema.extend({
  match: communitySearchMatchSchema,
});

export const communityCommentSchema = z.object({
  id: z.string(),
  communityId: z.string(),
  postId: z.string(),
  parentCommentId: z.string().nullable(),
  authorId: z.string().nullable(),
  authorKind: z.enum(["learner", "admin"]).nullable(),
  author: communityActorSchema.nullable(),
  content: z.string(),
  /** Members @mentioned in the content, with their current names. */
  mentions: z.array(communityMentionSchema),
  media: z.array(communityMediaSchema),
  reactions: z.array(communityReactionSchema),
  /** When the author last changed it; null if never edited. */
  editedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const notificationSchema = z.object({
  id: z.string(),
  type: z.string(),
  title: z.string(),
  body: z.string(),
  href: z.string().nullable(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export const notificationListQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export const notificationPreferenceTypeSchema = z.enum([
  "community_post_created",
  "community_post_liked",
  "community_comment",
  "community_comment_liked",
  "community_reply",
  "community_reply_liked",
  "community_thread_activity",
  "community_mention",
  "community_direct_message",
  "community_membership_granted",
  "community_membership_rejected",
  "community_challenge_completed",
  "course_section_unlocked",
]);
export const notificationPreferenceSchema = z.object({
  type: notificationPreferenceTypeSchema,
  appEnabled: z.boolean(),
  emailEnabled: z.boolean(),
});
/** What staff can be notified about. */
export const staffNotificationPreferenceTypeSchema = z.enum([
  "community_post_created",
  "community_comment",
  "community_reply",
  "community_mention",
  "community_direct_message",
  "community_content_reported",
  "community_membership_requested",
  "community_joined",
  "new_sale",
  "new_enrolment",
  "community_member_left",
  "checkout_refused",
  "plan_change_cancel_failed",
  "account_deletion_requested",
]);
export const staffNotificationPreferenceSchema = z.object({
  type: staffNotificationPreferenceTypeSchema,
  appEnabled: z.boolean(),
  emailEnabled: z.boolean(),
});
export const updateNotificationPreferenceBodySchema = z.object({
  appEnabled: z.boolean(),
  emailEnabled: z.boolean(),
});
/** How a learner's community emails arrive: one per activity, or one a day. */
export const notificationEmailDeliverySchema = z.enum(["instant", "daily"]);
export const learnerNotificationSettingsSchema = z.object({
  emailDelivery: notificationEmailDeliverySchema,
});
export const updateLearnerNotificationSettingsBodySchema = z.object({
  emailDelivery: notificationEmailDeliverySchema,
});

/** Web Push for the storefront app. `publicKey` is the VAPID application server key. */
export const learnerPushConfigSchema = z.object({
  enabled: z.boolean(),
  publicKey: z.string().nullable(),
});
export const learnerPushSubscriptionBodySchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(128),
  }),
});
export const removeLearnerPushSubscriptionBodySchema = z.object({
  endpoint: z.string().max(2048),
});

export const communityReportContentSchema = z.object({
  id: z.string(),
  content: z.string(),
  media: z.array(communityMediaSchema),
  gifUrls: z.array(z.string().url()),
  /** YouTube embed links; always empty for a comment. */
  videoUrls: z.array(z.string().url()),
  authorId: z.string().nullable(),
  authorKind: z.enum(["learner", "admin"]).nullable(),
  author: communityActorSchema.nullable(),
  /** Set for a reported post: whether its comments are turned off. */
  commentsLocked: z.boolean().optional(),
});

export const communityReportSchema = z.object({
  id: z.string(),
  communityId: z.string(),
  /** `message` is a direct message a member reported; staff see only that message. */
  contentType: z.enum(["post", "comment", "reply", "message"]),
  contentId: z.string(),
  contentParentId: z.string().nullable(),
  reporterId: z.string().nullable(),
  reporterKind: z.enum(["learner", "admin"]).nullable(),
  content: communityReportContentSchema.nullable(),
  authorId: z.string().nullable(),
  authorKind: z.enum(["learner", "admin"]).nullable(),
  reason: z.string(),
  status: z.enum(["pending", "accepted", "rejected"]),
  rejectionReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const communityListQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  spaceId: z.string().trim().min(1).max(100).optional(),
});

/** A page of the learner's saved posts, newest saved first. */
export const learnerSavedPostsQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const communityFeedSortSchema = z.enum(COMMUNITY_FEED_SORTS);
export const communityFeedTopPeriodSchema = z.enum(COMMUNITY_FEED_TOP_PERIODS);

/**
 * A learner's feed: all the spaces they can open, or one. Pinned posts come
 * first in every order.
 */
export const learnerFeedQuerySchema = communityListQuerySchema.extend({
  sort: communityFeedSortSchema.default(DEFAULT_COMMUNITY_FEED_SORT),
  /** How far back `top` looks for posts; ignored by the other orders. */
  period: communityFeedTopPeriodSchema.default(DEFAULT_COMMUNITY_FEED_TOP_PERIOD),
  /**
   * Show what is new since this time instead of since the stored last visit,
   * so the indicators hold while the learner changes the order.
   */
  since: z.string().datetime({ offset: true }).optional(),
});

export const markLearnerFeedSeenBodySchema = z.object({
  /** The space's feed; leave out for the home feed. */
  spaceId: z.string().trim().min(1).max(100).optional(),
});

/** How community search results are ordered: best match first, or newest post first. */
export const communitySearchSortSchema = z.enum(["relevance", "newest"]);

/** The admin list of a community's posts, optionally searched. */
export const communityPostListQuerySchema = communityListQuerySchema.extend({
  /** Search the posts and their comments; empty lists every post. */
  search: z.string().trim().max(200).optional(),
  /** Only posts and comments by this person (their `author.profileId`). */
  authorId: z.string().trim().min(1).max(100).optional(),
  /** Order of search results; ignored without `search`. */
  sort: communitySearchSortSchema.default("relevance"),
});

/**
 * A learner's search of the posts and comments in the spaces they can open.
 * `q` (and the admin list's `search`) are words to find: quote a phrase, put
 * `-` before a word to leave it out, `or` between alternatives. Each word also
 * matches longer words it starts.
 */
export const learnerFeedSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  spaceId: z.string().trim().min(1).max(100).optional(),
  /** Only posts and comments by this person (their `author.profileId`). */
  authorId: z.string().trim().min(1).max(100).optional(),
  sort: communitySearchSortSchema.default("relevance"),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const spaceUnlockSchema = z.object({
  entityType: z.enum(["community", "product"]),
  entityId: z.string().min(1).optional(),
  planIds: z.array(z.string().min(1)).default([]),
});
export const spaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  logo: z.string(),
  featuredImage: mediaRefSchema.nullable(),
  follow: z.boolean(),
  whoCanPost: z.enum(["members", "admin"]),
  /**
   * Whether community members whose plan doesn't open the space still see it
   * listed, locked, with a way to upgrade to a plan that does.
   */
  showWhenLocked: z.boolean(),
  position: z.number().int(),
  unlocks: z.array(spaceUnlockSchema),
  canPost: z.boolean().optional(),
  followed: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
/** A space as a learner sees it, with the course it is the discussion of. */
export const learnerSpaceSchema = spaceSchema.extend({
  /** The course whose discussion this space is, or null for a community space. */
  productId: z.string().nullable(),
});
/**
 * A community space the member's plan doesn't open. Only what the listing
 * needs: never its posts, followers or unlock rules.
 */
export const lockedLearnerSpaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  logo: z.string(),
  featuredImage: mediaRefSchema.nullable(),
  position: z.number().int(),
  /** The community whose plans open the space. */
  communityId: z.string(),
  /** The community's plans, on sale now, that open the space. */
  upgradePlanIds: z.array(z.string()),
});
export const createSpaceBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(8000).optional(),
  logo: z.string().max(80).optional(),
  featuredImage: mediaRefSchema.nullable().optional(),
  unlocks: z.array(spaceUnlockSchema).optional(),
  follow: z.boolean().optional(),
  whoCanPost: z.enum(["members", "admin"]).optional(),
  showWhenLocked: z.boolean().optional(),
});
export const updateSpaceBodySchema = createSpaceBodySchema.partial();
export const orderSpacesBodySchema = z.object({
  spaceIds: z.array(z.string().min(1)).min(1),
});
export const deleteSpaceBodySchema = z.object({
  destinationSpaceId: z.string().min(1).optional(),
});
export const createSpacePostBodySchema = z.object({
  title: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(COMMUNITY_CONTENT_MAX_LENGTH),
  mediaIds: z.array(z.string().min(1)).max(10).optional(),
  gifUrls: communityGifUrlsSchema,
  videoUrls: communityVideoUrlsSchema,
  /** A poll for members to vote in. */
  poll: communityPollInputSchema.optional(),
});

/**
 * A community post the team is still writing, or has scheduled. Learners never
 * see one until it is published: it is not a post yet, so it is in no feed,
 * search, notification or export.
 */
export const communityPostDraftSchema = z.object({
  id: z.string(),
  /** The space it will be posted in; null once that space was deleted. */
  spaceId: z.string().nullable(),
  spaceName: z.string().nullable(),
  /** The team member it is posted as. */
  author: z.object({ id: z.string(), name: z.string() }).nullable(),
  title: z.string(),
  /** Rich text (an editor document as JSON) or plain text. */
  content: z.string(),
  mediaIds: z.array(z.string()),
  gifUrls: z.array(z.string()),
  videoUrls: z.array(z.string()),
  poll: communityPostDraftPollSchema.nullable(),
  status: z.enum(COMMUNITY_POST_DRAFT_STATUSES),
  /** UTC; set while scheduled. */
  scheduledAt: z.string().nullable(),
  /** The IANA time zone it was scheduled in. */
  timeZone: z.string().nullable(),
  repeat: z.enum(COMMUNITY_POST_DRAFT_REPEATS),
  /** Why a due post could not go out and was turned back into a draft. */
  failureReason: z.enum(COMMUNITY_POST_DRAFT_FAILURES).nullable(),
  /** The post a weekly schedule published last. */
  lastPublishedPostId: z.string().nullable(),
  lastPublishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const listCommunityPostDraftsQuerySchema = z.object({
  status: z.enum(COMMUNITY_POST_DRAFT_STATUSES).optional(),
});
/** A draft may be saved half-written; scheduling and publishing need a title and text. */
export const createCommunityPostDraftBodySchema = z.object({
  spaceId: z.string().min(1),
  title: z.string().max(300).optional(),
  content: z.string().max(COMMUNITY_CONTENT_MAX_LENGTH).optional(),
  mediaIds: z.array(z.string().min(1)).max(10).optional(),
  gifUrls: communityGifUrlsSchema,
  videoUrls: communityVideoUrlsSchema,
  /** The poll to publish with it; null removes it. */
  poll: communityPostDraftPollSchema.nullable().optional(),
});
export const updateCommunityPostDraftBodySchema = createCommunityPostDraftBodySchema.partial();
export const scheduleCommunityPostDraftBodySchema = z.object({
  /** When to publish, with an offset; must be in the future. */
  scheduledAt: z.string().datetime({ offset: true }),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidTimeZone, "Use an IANA time zone, such as Europe/Berlin."),
  repeat: z.enum(COMMUNITY_POST_DRAFT_REPEATS).optional(),
});

const eventUrlSchema = z
  .string()
  .trim()
  .max(EVENT_URL_MAX_LENGTH)
  .url()
  .regex(/^https?:\/\//i, "Use an http or https link.");
const eventTimeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, "Use an IANA time zone, such as Europe/Berlin.");
const eventInstantSchema = z.string().datetime({ offset: true });

/** An event as the school's team manages it. */
export const eventSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Rich text (an editor document as JSON) or plain text. */
  description: z.string(),
  /** UTC. */
  startsAt: z.string(),
  endsAt: z.string(),
  /** The IANA time zone it was scheduled in; viewers also see their own. */
  timeZone: z.string(),
  joinUrl: z.string().nullable(),
  recordingUrl: z.string().nullable(),
  status: z.enum(EVENT_STATUSES),
  audience: z.enum(EVENT_AUDIENCES),
  /** The product whose learners may attend, for a product event. */
  productId: z.string().nullable(),
  /** For a community event: the community plans whose members may attend; empty is every member. */
  communityPlanIds: z.array(z.string()),
  rsvpCounts: z.object({ going: z.number().int(), notGoing: z.number().int() }),
  publishedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const createEventBodySchema = z.object({
  title: z.string().trim().min(1).max(EVENT_TITLE_MAX_LENGTH),
  description: z.string().max(EVENT_DESCRIPTION_MAX_LENGTH).optional(),
  /** ISO 8601 with an offset, e.g. 2026-03-10T15:00:00Z. */
  startsAt: eventInstantSchema,
  endsAt: eventInstantSchema,
  timeZone: eventTimeZoneSchema,
  joinUrl: eventUrlSchema.nullable().optional(),
  recordingUrl: eventUrlSchema.nullable().optional(),
  audience: z.enum(EVENT_AUDIENCES),
  productId: z.string().min(1).max(100).nullable().optional(),
  communityPlanIds: z.array(z.string().min(1).max(100)).max(50).optional(),
});
export const updateEventBodySchema = createEventBodySchema.partial();
export const listEventsQuerySchema = z.object({
  status: z.enum(EVENT_STATUSES).optional(),
  /** upcoming: not yet ended, soonest first. past: ended, latest first. */
  when: z.enum(["upcoming", "past"]).optional(),
  productId: z.string().min(1).max(100).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const eventRsvpSchema = z.object({
  /** The learner's contact id. */
  contactId: z.string(),
  name: z.string(),
  email: z.string(),
  response: z.enum(EVENT_RSVP_RESPONSES),
  respondedAt: z.string(),
});
export const listEventRsvpsQuerySchema = z.object({
  response: z.enum(EVENT_RSVP_RESPONSES).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
/** An event as a learner or a site visitor sees it. */
export const learnerEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  timeZone: z.string(),
  status: z.enum(["published", "cancelled"]),
  audience: z.enum(EVENT_AUDIENCES),
  product: z.object({ id: z.string(), title: z.string() }).nullable(),
  /**
   * Given only to signed-in people who may attend, from 15 minutes before the
   * start until the end; null otherwise (see joinOpensAt and signInToJoin).
   */
  joinUrl: z.string().nullable(),
  /** When the join link appears. */
  joinOpensAt: z.string(),
  /**
   * True for a visitor who isn't signed in when the event has a join link
   * they would get once signed in: it is published, not over, and has one.
   */
  signInToJoin: z.boolean(),
  /** Given to signed-in people who may attend once the event is over. */
  recordingUrl: z.string().nullable(),
  /**
   * True for a visitor who isn't signed in when the event is over and has a
   * recording they would get once signed in.
   */
  signInToWatch: z.boolean(),
  /** The viewer's answer; null when they haven't answered or aren't signed in. */
  rsvp: z.enum(EVENT_RSVP_RESPONSES).nullable(),
  /** Whether the viewer may answer now: signed in, with access, before the end. */
  canRsvp: z.boolean(),
  googleCalendarUrl: z.string(),
});
export const learnerEventListQuerySchema = z.object({
  when: z.enum(["upcoming", "past"]).default("upcoming"),
  /**
   * Only events for these audiences: one, or several separated by commas,
   * e.g. `community,public` for everything a community member may attend.
   */
  audience: z
    .string()
    .max(100)
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const audiences = parseEventAudiences(value);
      if (!audiences) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Use one or more of ${EVENT_AUDIENCES.join(", ")}, separated by commas.`,
        });
        return z.NEVER;
      }
      return audiences;
    }),
  productId: z.string().min(1).max(100).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const publicEventListQuerySchema = learnerEventListQuerySchema.omit({
  audience: true,
  productId: true,
});
export const setEventRsvpBodySchema = z.object({
  response: z.enum(EVENT_RSVP_RESPONSES),
});
export const eventCalendarFileSchema = z.object({
  fileName: z.string(),
  contentType: z.literal("text/calendar"),
  /** The .ics file's text. */
  content: z.string(),
});

/**
 * A page of a post's comments, in thread order: `limit` top-level comments,
 * oldest first, each followed by all of its replies. `commentId` returns the
 * page that starts with that comment's thread (for links to one comment);
 * `before` returns the threads just before a page's `previousCursor`.
 */
export const communityCommentListQuerySchema = communityListQuerySchema
  .omit({ spaceId: true })
  .extend({
    before: z.string().max(500).optional(),
    commentId: z.string().trim().min(1).max(100).optional(),
  });

export const communityCommentPageSchema = z.object({
  items: z.array(communityCommentSchema),
  nextCursor: z.string().nullable(),
  /** Pass as `before` to load the threads ahead of this page; null at the start. */
  previousCursor: z.string().nullable().optional(),
});

export const communityMembershipListQuerySchema = communityListQuerySchema.extend({
  status: z
    .enum(["active", "payment_failed", "expired", "pending", "rejected", "paused", "banned"])
    .optional(),
  /** Matches the member's name or email, ignoring case. */
  search: z.string().trim().max(200).optional(),
  /** `true` lists only active members on a free trial. */
  trialing: trialingFilterSchema,
});

/** How many of a community's members have each status, for the list's search. */
export const communityMemberStatusCountsSchema = z.object({
  active: z.number().int().nonnegative(),
  payment_failed: z.number().int().nonnegative(),
  expired: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  paused: z.number().int().nonnegative(),
  banned: z.number().int().nonnegative(),
});
export type CommunityMemberStatusCounts = z.infer<typeof communityMemberStatusCountsSchema>;

export const communityMembersExportQuerySchema = z.object({
  status: communityMembershipListQuerySchema.shape.status,
  search: communityMembershipListQuerySchema.shape.search,
});

/** The community's member list as a CSV file, with the list's filters applied. */
export const communityMembersExportSchema = z.object({
  fileName: z.string(),
  contentType: z.literal("text/csv"),
  /** The CSV text: one header row, then one row per member. */
  csv: z.string(),
  rowCount: z.number().int().nonnegative(),
  /** True when the list had more members than one export holds. */
  truncated: z.boolean(),
});
export type CommunityMembersExport = z.infer<typeof communityMembersExportSchema>;

export const COMMUNITY_MEMBERS_BULK_LIMIT = 100;

/**
 * One decision for several members at once. `approve` lets waiting people in,
 * `reject` turns down waiting people, `remove` takes active members out.
 * Rejecting and removing need a reason, which the learners are told.
 *
 * Name the members with `membershipIds`, or pass `match` to act on every
 * member matching the list's status and search filters. A `match` call handles
 * up to {@link COMMUNITY_MEMBERS_BULK_LIMIT} members (oldest first) and
 * returns a `nextCursor`; call again with it as `cursor` until it is null.
 */
export const bulkUpdateCommunityMembersBodySchema = z.object({
  action: z.enum(["approve", "reject", "remove"]),
  membershipIds: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(COMMUNITY_MEMBERS_BULK_LIMIT)
    .optional(),
  match: z
    .object({
      status: communityMembershipListQuerySchema.shape.status,
      search: communityMembershipListQuerySchema.shape.search,
    })
    .optional(),
  /** With `match`: the `nextCursor` of the previous call. */
  cursor: z.string().max(500).optional(),
  rejectionReason: z.string().trim().max(2_000).optional(),
});
export type BulkUpdateCommunityMembersBody = z.infer<
  typeof bulkUpdateCommunityMembersBodySchema
>;

export const bulkUpdateCommunityMembersResultSchema = z.object({
  /** One result per requested membership, in the order asked. */
  results: z.array(
    z.object({
      membershipId: z.string(),
      ok: z.boolean(),
      membership: communityMembershipSchema.optional(),
      error: platformErrorSchema.optional(),
    }),
  ),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** With `match`: pass as `cursor` to handle the next members; null when done. */
  nextCursor: z.string().nullable().optional(),
});
export type BulkUpdateCommunityMembersResult = z.infer<
  typeof bulkUpdateCommunityMembersResultSchema
>;

export const communityStatusQuerySchema = communityListQuerySchema.extend({
  status: z.enum(["pending", "accepted", "rejected"]).optional(),
});

export const updateCommunityPostBodySchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  content: z.string().trim().min(1).max(COMMUNITY_CONTENT_MAX_LENGTH).optional(),
  mediaIds: communityMediaIdsSchema,
  gifUrls: communityGifUrlsSchema,
  videoUrls: communityVideoUrlsSchema,
  /**
   * The author adds, changes or removes (null) the poll. Once anyone voted,
   * its options and choice type stay as they are and it can't be removed.
   */
  poll: communityPollInputSchema.nullable().optional(),
  /** Ends voting now; the author or a moderator. A closed poll stays closed. */
  closePoll: z.literal(true).optional(),
  pinned: z.boolean().optional(),
  /** Turns comments off (true) or back on (false); moderators only. */
  commentsLocked: z.boolean().optional(),
});

/**
 * A member's change to a post: the author edits its title, text and media, or
 * moves it to another space they may post in; a moderator pins it or turns its
 * comments off.
 */
export const updateLearnerCommunityPostBodySchema = updateCommunityPostBodySchema.extend({
  /** The space to move the post to. The author must be allowed to post there. */
  spaceId: z.string().trim().min(1).max(100).optional(),
});
export type UpdateLearnerCommunityPostBody = z.infer<
  typeof updateLearnerCommunityPostBodySchema
>;

export const createCommunityCommentBodySchema = z.object({
  content: z.string().trim().min(1).max(COMMUNITY_CONTENT_MAX_LENGTH),
  parentCommentId: z.string().min(1).nullable().optional(),
  mediaIds: communityMediaIdsSchema,
});

export const updateCommunityCommentBodySchema = z.object({
  content: z.string().trim().min(1).max(COMMUNITY_CONTENT_MAX_LENGTH),
  mediaIds: communityMediaIdsSchema,
});

export const communityReactionBodySchema = z.object({
  entityType: z.enum(["post", "comment", "reply"]),
  entityId: z.string().min(1),
  emoji: z.enum(["👍", "❤️", "😄", "🎉", "😢", "😮"]),
});

export const communitySubscriptionBodySchema = z.object({
  subscribed: z.boolean(),
});

export const createCommunityReportBodySchema = z.object({
  contentType: z.enum(["post", "comment", "reply"]),
  contentId: z.string().min(1),
  reason: z.string().trim().min(1).max(2_000),
});

export const updateCommunityReportBodySchema = z.object({
  status: z.enum(["pending", "accepted", "rejected"]),
  rejectionReason: z.string().max(2_000).nullable().optional(),
});

export const inviteCommunityMemberBodySchema = z.object({
  email: z.string().trim().email().max(320),
  name: z.string().trim().max(200).default(""),
  planId: z.string().min(1),
});

export const updateCommunityMembershipBodySchema = z.object({
  status: z.enum(["active", "pending", "rejected"]).optional(),
  role: z.enum(["member", "moderator", "owner"]).optional(),
  rejectionReason: z.string().max(2_000).nullable().optional(),
});

/** The longest suspension or timed mute, in days. */
export const COMMUNITY_MODERATION_MAX_DAYS = 3_650;
const moderationDaysSchema = z.number().int().min(1).max(COMMUNITY_MODERATION_MAX_DAYS);
/** Why the member was moderated. Only the school's team sees it, in the member's history. */
const moderationReasonSchema = z.string().trim().max(2_000).nullable().optional();

/**
 * Ban a member, or suspend them for `days`. They lose access at once and
 * can't rejoin (free join, checkout or invite) with the same account or
 * email until the ban is lifted or the suspension ends. Billing is not
 * touched: a subscription keeps renewing until the school cancels it.
 */
export const banCommunityMemberBodySchema = z.object({
  days: moderationDaysSchema.optional(),
  reason: moderationReasonSchema,
  /** Also remove all the member's posts and comments in the community. */
  removeContent: z.boolean().optional(),
});

/** Mute a member (read-only), for `days` or until unmuted. */
export const muteCommunityMemberBodySchema = z.object({
  days: moderationDaysSchema.optional(),
  reason: moderationReasonSchema,
});

/** Lift a ban, suspension or mute, or remove a member's content, with an optional reason. */
export const communityModerationReasonBodySchema = z
  .object({ reason: moderationReasonSchema })
  .default({});

export const communityModerationResultSchema = z.object({
  membership: communityMembershipSchema,
  removedPosts: z.number().int().nonnegative(),
  removedComments: z.number().int().nonnegative(),
  /**
   * The member still has an active subscription to the community: moderation
   * never stops billing, so the school cancels it where subscriptions are managed.
   */
  billingContinues: z.boolean(),
});
export type CommunityModerationResult = z.infer<typeof communityModerationResultSchema>;

export const communityModerationActionSchema = z.enum([
  "banned",
  "suspended",
  "unbanned",
  "muted",
  "unmuted",
  "content_removed",
]);

/** One entry of a member's moderation history. */
export const communityModerationEventSchema = z.object({
  id: z.string(),
  action: communityModerationActionSchema,
  reason: z.string().nullable(),
  /** When the suspension or mute ends on its own. */
  expiresAt: z.string().nullable(),
  removedPosts: z.number().int().nonnegative(),
  removedComments: z.number().int().nonnegative(),
  /** Who acted; null once their account is gone. */
  actor: z
    .object({ kind: z.enum(["admin", "moderator"]), name: z.string() })
    .nullable(),
  createdAt: z.string(),
});
export type CommunityModerationEvent = z.infer<typeof communityModerationEventSchema>;

/** A community moderator's action on the learner site, on a member named by profile id. */
export const moderateLearnerCommunityMemberBodySchema = z.object({
  action: z.enum(["ban", "unban", "mute", "unmute", "remove_content"]),
  days: moderationDaysSchema.optional(),
  reason: moderationReasonSchema,
  removeContent: z.boolean().optional(),
});

export const leaveCommunityBodySchema = z.object({}).default({});
/**
 * `left` is true when the membership ended now. Leaving a subscription keeps
 * the membership until the paid period ends: `left` is then false and
 * `accessEndsAt` says when it ends (null if the payment provider didn't say).
 * Leaving while a join request is still waiting withdraws it; a request that
 * already paid is refunded and its subscription cancelled first.
 */
export const leaveCommunityResponseSchema = z.object({
  left: z.boolean(),
  accessEndsAt: z.string().nullable(),
});

export const previewGrantSchema = z.object({
  token: z.string(),
  schoolId: z.string(),
  productId: z.string(),
  expiresAt: z.string(),
});

export const createPreviewGrantBodySchema = z.object({
  ttlSeconds: z.number().int().min(60).max(3600).default(900),
});

/** Lesson pages are written as Tiptap JSON (`content`) or Markdown (`markdown`), not both. */
const lessonMarkdownSchema = z.string().max(1024 * 1024);
const oneContentForm = (body: { content?: unknown; markdown?: unknown }) =>
  body.content === undefined || body.markdown === undefined;
const oneContentFormMessage = { message: "send content or markdown, not both" };

export const createLessonBodySchema = z
  .object({
    title: z.string().min(1).max(200),
    type: lessonTypeSchema.default("page"),
    content: z.record(z.string(), z.unknown()).optional(),
    markdown: lessonMarkdownSchema.optional(),
    mediaId: z.string().min(1).nullable().optional(),
    requiresEnrollment: z.boolean().optional(),
    status: z.enum(["draft", "published"]).optional(),
    sectionId: z.string().min(1).optional(),
    dripDelaySeconds: z.number().int().min(0).max(315_360_000).nullable().optional(),
    dripAt: z.string().datetime().nullable().optional(),
  })
  .refine(oneContentForm, oneContentFormMessage);

/**
 * A page's `content` or `markdown` is saved as its draft: learners keep
 * reading the published content until `publishLessonContent`, or until
 * `status` changes to `published`, which publishes the draft too.
 */
export const updateLessonBodySchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    content: z.record(z.string(), z.unknown()).optional(),
    markdown: lessonMarkdownSchema.optional(),
    /** The lesson's `contentVersion` the change is based on. Required with `content` or `markdown`. */
    expectedContentVersion: z.number().int().positive().optional(),
    mediaId: z.string().min(1).nullable().optional(),
    requiresEnrollment: z.boolean().optional(),
    /** `published` makes the lesson live and publishes its draft content with it. */
    status: z.enum(["draft", "published"]).optional(),
    sectionId: z.string().min(1).nullable().optional(),
    dripDelaySeconds: z.number().int().min(0).max(315_360_000).nullable().optional(),
    dripAt: z.string().datetime().nullable().optional(),
  })
  .refine(oneContentForm, oneContentFormMessage);

/** Publishing or discarding a lesson's draft content. */
export const lessonDraftActionBodySchema = z.object({
  /** The `contentVersion` the author last saw; a mismatch fails with `conflict`. */
  expectedContentVersion: z.number().int().positive().optional(),
});

export const createSectionBodySchema = z.object({
  title: z.string().min(1).max(200),
  dripEnabled: z.boolean().optional(),
  dripType: z.enum(["relative-date", "exact-date"]).nullable().optional(),
  dripDelaySeconds: z.number().int().min(0).max(315_360_000).nullable().optional(),
  dripAt: z.string().datetime().nullable().optional(),
  /** Notify and email learners when the section unlocks. On by default
   * when the section starts dripping. */
  dripEmailEnabled: z.boolean().optional(),
});

export const updateSectionBodySchema = z.object({
  title: z.string().min(1).max(200).optional(),
  dripEnabled: z.boolean().optional(),
  dripType: z.enum(["relative-date", "exact-date"]).nullable().optional(),
  dripDelaySeconds: z.number().int().min(0).max(315_360_000).nullable().optional(),
  dripAt: z.string().datetime().nullable().optional(),
  /** Notify and email learners when the section unlocks. On by default
   * when the section starts dripping. */
  dripEmailEnabled: z.boolean().optional(),
});

export const reorderSectionsBodySchema = z.object({
  sectionIds: z.array(z.string().min(1)),
});

export const reorderLessonsBodySchema = z.object({
  lessonIds: z.array(z.string().min(1)),
  sectionAssignments: z
    .array(
      z.object({
        lessonId: z.string().min(1),
        sectionId: z.string().min(1).nullable(),
      }),
    )
    .optional(),
});

export const learnerSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  email: z.string().email(),
  name: z.string(),
  avatarMediaId: z.string().nullable(),
  image: z.string().url().nullable(),
  bio: z.string(),
  /** Community profile: a one-line description shown under the name. */
  headline: z.string(),
  location: z.string(),
  links: z.array(profileLinkSchema),
  emailUpdatesEnabled: z.boolean(),
  /** When the learner last asked the school to delete their account, if ever. */
  deletionRequestedAt: z.string().nullable(),
});
/** A learner just signed in with an emailed code. */
export const learnerSignInSchema = learnerSchema.extend({
  /** True while the name is still the placeholder made from the email
   * address, so the site can ask for a real one. */
  needsName: z.boolean(),
});
export const adminLearnerSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  email: z.string().email(),
  name: z.string(),
  status: z.enum(["active", "deactivated"]),
  createdAt: z.string(),
});
export const listLearnersQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export const updateLearnerBodySchema = z.object({
  status: z.enum(["active", "deactivated"]),
});

export const contactMarketingSchema = z.object({
  subscribed: z.boolean(),
  tags: z.array(z.string()),
});
export type ContactMarketing = z.infer<typeof contactMarketingSchema>;

export const contactSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  email: z.string().email(),
  name: z.string(),
  bio: z.string(),
  avatar: mediaRefSchema.nullable(),
  status: z.enum(["active", "deactivated", "deletion_pending"]),
  registrationStatus: z.enum(["newsletter_only", "registered"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActiveAt: z.string().nullable(),
  /** When the contact last asked, from their account, to be deleted. */
  deletionRequestedAt: z.string().nullable(),
  marketing: contactMarketingSchema,
});
export type Contact = z.infer<typeof contactSchema>;

export const contactFilterItemSchema = z.union([
  z.object({
    name: z.literal("email"),
    condition: z.enum(["Is exactly", "Contains", "Does not contain"]),
    value: z.string(),
  }),
  z.object({
    name: z.literal("product"),
    condition: z.enum(["Has", "Does not have"]),
    value: z.string(),
    valueLabel: z.string().optional(),
  }),
  z.object({
    name: z.literal("community"),
    condition: z.enum(["Is a member", "Is not a member"]),
  }),
  z.object({
    name: z.enum(["lastActive", "signedUp"]),
    condition: z.enum(["Before", "After", "On"]),
    value: z.string(),
  }),
  z.object({
    name: z.literal("subscription"),
    condition: z.enum(["Subscribed", "Not subscribed"]),
  }),
  z.object({
    name: z.literal("tag"),
    condition: z.enum(["Has", "Does not have"]),
    value: z.string(),
  }),
  z.object({
    name: z.literal("permission"),
    condition: z.enum(["Has", "Does not have"]),
    value: z.enum(COURSELIT_PERMISSIONS),
  }),
]);
export type ContactFilter = z.infer<typeof contactFilterItemSchema>;

/** Far more conditions than the filter editor is ever used with. */
export const MAX_CONTACT_FILTERS = 500;

const contactFilterListSchema = z
  .array(contactFilterItemSchema)
  .max(MAX_CONTACT_FILTERS);

export const contactFilterSetSchema = z.object({
  version: z.literal(1).default(1),
  aggregator: z.enum(["and", "or"]),
  // An array checks every item even when it is too long, and each condition is
  // tried against every kind of filter, so the length is checked first.
  filters: z.preprocess((value, ctx) => {
    if (Array.isArray(value) && value.length > MAX_CONTACT_FILTERS) {
      ctx.addIssue({
        code: z.ZodIssueCode.too_big,
        type: "array",
        maximum: MAX_CONTACT_FILTERS,
        inclusive: true,
        fatal: true,
      });
      return z.NEVER;
    }
    return value;
  }, contactFilterListSchema) as unknown as typeof contactFilterListSchema,
});
export type ContactFilterSet = z.infer<typeof contactFilterSetSchema>;

export const contactSegmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  filter: contactFilterSetSchema,
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type ContactSegment = z.infer<typeof contactSegmentSchema>;

export const listContactsQuerySchema = z.object({
  q: z.string().optional(),
  segmentId: z.string().optional(),
  filter: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  rowsPerPage: z.coerce.number().int().min(1).max(100).default(20),
});

export const createContactBodySchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(1).max(200).optional(),
  subscribedToUpdates: z.boolean().default(true),
});
export type CreateContactBody = z.infer<typeof createContactBodySchema>;

const importCustomFieldScalarSchema = z.union([z.string(), z.number(), z.boolean()]);

export const importContactRowSchema = z.object({
  /** Validated per row; an invalid address is reported as skipped. */
  email: z.string().max(320),
  name: z.string().max(200).optional(),
  tags: z.array(z.string().max(100)).max(100).optional(),
  /** The source platform's status (Active, Unsubscribed, Cleaned, ...). Empty means subscribed. */
  status: z.string().max(100).optional(),
  /** Original signup date. */
  createdAt: z.string().max(100).optional(),
  /** When the person opted in on the source platform. */
  optedInAt: z.string().max(100).optional(),
  customFields: z
    .record(
      z.union([importCustomFieldScalarSchema, z.array(importCustomFieldScalarSchema)]),
    )
    .optional(),
  /** The CSV line, echoed back in `skipped`. */
  row: z.number().int().optional(),
});

export const importContactsBodySchema = z.object({
  contacts: z.array(importContactRowSchema).min(1).max(1000),
  /** Added to every imported contact. */
  tags: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  /** Contacts who never confirmed: skip them (default) or import them unsubscribed. */
  pending: z.enum(["skip", "unsubscribed"]).optional(),
  /** Where the rows came from, e.g. the CSV file name. */
  source: z.string().max(200).optional(),
  /** Required when any row would be imported subscribed: the admin confirms
   * these people agreed to receive marketing email. */
  consentConfirmed: z.boolean().optional(),
});
export type ImportContactsBody = z.infer<typeof importContactsBodySchema>;

export const importContactsResultSchema = z.object({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  /** Imported as bounced or complained, so they won't be emailed. */
  suppressed: z.number().int().nonnegative(),
  skipped: z.array(
    z.object({
      row: z.number().int().optional(),
      email: z.string(),
      reason: z.enum([
        "invalid_email",
        "duplicate",
        "pending_confirmation",
        "unknown_status",
        "plan_limit_reached",
        "deletion_pending",
      ]),
    }),
  ),
});
export type ImportContactsResult = z.infer<typeof importContactsResultSchema>;

/** A contact's photo: an image in the school's media library, by its ID. */
export const contactAvatarInputSchema = z
  .object({ mediaId: z.string().min(1) })
  .describe(
    "A public PNG, JPEG or WebP image in the school's media library. Its address comes from the library; any address sent is ignored.",
  );

export const updateContactBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  bio: z.string().max(2000).optional(),
  avatar: contactAvatarInputSchema.nullable().optional(),
  status: z.enum(["active", "deactivated"]).optional(),
});
export type UpdateContactBody = z.infer<typeof updateContactBodySchema>;

export const updateContactMarketingBodySchema = z.object({
  subscribed: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
});
export type UpdateContactMarketingBody = z.infer<
  typeof updateContactMarketingBodySchema
>;

export const filterPreviewBodySchema = z.object({
  filter: contactFilterSetSchema,
  excludeFilter: contactFilterSetSchema
    .nullable()
    .optional()
    .describe(
      "Leaves out contacts who match this filter, like a broadcast's or sequence's excludeFilter.",
    ),
  page: z.coerce.number().int().min(1).default(1),
  rowsPerPage: z.coerce.number().int().min(1).max(100).default(20),
});

export const createContactSegmentBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  filter: contactFilterSetSchema,
});

export const updateContactSegmentBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  filter: contactFilterSetSchema.optional(),
});

export const contactTagSummarySchema = z.object({
  tag: z.string(),
  contactCount: z.number().int().nonnegative(),
});
export type ContactTagSummary = z.infer<typeof contactTagSummarySchema>;

export const contactTagReferencesSchema = z.object({
  tag: z.string(),
  contactCount: z.number().int().nonnegative(),
  segments: z.array(z.object({ segmentId: z.string(), name: z.string() })),
  sequences: z.array(
    z.object({
      sequenceId: z.string(),
      title: z.string(),
      type: z.enum(["broadcast", "sequence"]),
      status: z.string(),
      usages: z.array(z.enum(["filter", "exclude_filter", "trigger", "email_action"])),
    }),
  ),
  signupForms: z.array(z.object({ formId: z.string(), name: z.string() })),
});
export type ContactTagReferences = z.infer<typeof contactTagReferencesSchema>;

export const renameContactTagBodySchema = z.object({
  name: z.string().trim().min(1),
});
export type RenameContactTagBody = z.infer<typeof renameContactTagBodySchema>;

export const renameContactTagResultSchema = z.object({
  tag: z.string(),
  previousTag: z.string(),
  contactsUpdated: z.number().int().nonnegative(),
  segmentsUpdated: z.number().int().nonnegative(),
  sequencesUpdated: z.number().int().nonnegative(),
  signupFormsUpdated: z.number().int().nonnegative(),
});
export type RenameContactTagResult = z.infer<typeof renameContactTagResultSchema>;

export const deleteContactTagResultSchema = z.object({
  tag: z.string(),
  contactsUpdated: z.number().int().nonnegative(),
  references: contactTagReferencesSchema,
});
export type DeleteContactTagResult = z.infer<typeof deleteContactTagResultSchema>;

export const contactDataExportFormatSchema = z.enum(["json", "zip"]);
export type ContactDataExportFormat = z.infer<typeof contactDataExportFormatSchema>;

export const exportContactDataBodySchema = z.object({
  /**
   * `json` returns the whole export as one JSON document. `zip` returns the
   * same data as a zip archive (`data.json` plus one CSV per list), base64
   * encoded, for the download button.
   */
  format: contactDataExportFormatSchema.default("json"),
});
export type ExportContactDataBody = z.infer<typeof exportContactDataBodySchema>;

/**
 * Everything the school holds about one learner. `profile` is one object;
 * every entry of `sections` is a list of flat rows, which the zip also
 * writes as a CSV file named after the section.
 */
export const contactDataExportSchema = z.object({
  schemaVersion: z.literal(1),
  exportedAt: z.string(),
  contactId: z.string(),
  profile: z.record(z.string(), z.unknown()),
  sections: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
  /** What is left out of a section, or could not be read, and why. */
  notices: z.array(z.object({ section: z.string(), message: z.string() })),
});
export type ContactDataExport = z.infer<typeof contactDataExportSchema>;

export const exportContactDataResultSchema = z.object({
  format: contactDataExportFormatSchema,
  fileName: z.string(),
  contentType: z.string(),
  /** Set for `json`. */
  data: contactDataExportSchema.optional(),
  /** Set for `zip`: the archive's bytes, base64 encoded. */
  contentBase64: z.string().optional(),
});
export type ExportContactDataResult = z.infer<typeof exportContactDataResultSchema>;

export const learnerAccountDeletionRequestSchema = z.object({
  /** When the request reached the school; null once it is withdrawn. */
  deletionRequestedAt: z.string().nullable(),
});
export type LearnerAccountDeletionRequest = z.infer<
  typeof learnerAccountDeletionRequestSchema
>;

/** The text a person saw when they opted in to marketing email, kept in
 * their consent history. */
const consentWordingSchema = z.string().max(2_000);

/** One entry of a contact's marketing email consent history, as the mailing
 * service keeps it. */
export const contactConsentRecordSchema = z.object({
  id: z.string(),
  action: z.enum(["opt_in", "opt_out", "suppressed"]),
  /** How the change reached the mailing service: `api` for CourseLit's own
   * changes, `unsubscribe_link`, `list_unsubscribe`, `suppression` (bounces
   * and complaints), `pre_tracking` (before records were kept), and so on. */
  channel: z.string(),
  /** Where in CourseLit it happened, e.g. `newsletter_signup`. */
  source: z.string().nullable(),
  wording: z.string().nullable(),
  /** Who made it: the person (`contact`), the school (`app`, an admin or
   * CourseLit itself) or the mailing service (`system`). */
  actor: z.enum(["contact", "app", "system"]),
  /** The admin who made it, when one did: their user id and current name. */
  adminId: z.string().nullable(),
  adminName: z.string().nullable(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  doubleOptIn: z.boolean().nullable(),
  recordedAt: z.string(),
  /** When the person agreed, if earlier than `recordedAt`. */
  consentedAt: z.string().nullable(),
});
export type ContactConsentRecord = z.infer<typeof contactConsentRecordSchema>;
export const contactConsentHistorySchema = z.object({
  items: z.array(contactConsentRecordSchema),
});

export const newsletterSubscribeBodySchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(1).max(200).optional(),
  tags: z.array(z.string()).optional(),
  /** The signup block's heading and text as the visitor saw them. */
  consentWording: consentWordingSchema.optional(),
});
export type NewsletterSubscribeBody = z.infer<typeof newsletterSubscribeBodySchema>;
/** The token from a double opt-in confirmation link. */
export const newsletterConfirmBodySchema = z.object({
  token: z.string().trim().min(1).max(200),
});
export type NewsletterConfirmBody = z.infer<typeof newsletterConfirmBodySchema>;
/** The token in a learner notification email's unsubscribe link. */
export const notificationEmailTokenPathParams = z.object({
  schoolId: z.string().min(1).max(64),
  token: z.string().min(1).max(200),
});
export const notificationEmailUnsubscribeSchema = z.object({
  status: z.literal("unsubscribed"),
  /** The school's name, which the confirmation page names. */
  schoolName: z.string(),
  /** `type`: one kind of notification email; `all`: all community email
   * (a digest's link). */
  scope: z.enum(["type", "all"]),
  /** The notification type turned off, when `scope` is `type`. */
  type: z.string().nullable(),
  /** The types whose email this turned off, for an undo. */
  changedTypes: z.array(z.string()),
});
export type NotificationEmailUnsubscribe = z.infer<typeof notificationEmailUnsubscribeSchema>;
export const notificationEmailResubscribeBodySchema = z.object({
  /** For a link to all community email: the types to turn back on, usually
   * the `changedTypes` the unsubscribe returned. All of them when absent. */
  types: z.array(z.string().max(64)).max(32).optional(),
});
export const leadMagnetSignUpBodySchema = z.object({
  productId: z.string().min(1),
  email: z.string().trim().email(),
  /** What the visitor saw next to the email field. */
  consentWording: consentWordingSchema.optional(),
});
export type LeadMagnetSignUpBody = z.infer<typeof leadMagnetSignUpBodySchema>;
export const updateLearnerProfileBodySchema = z.object({
  /** Left out, the learner keeps their current name. */
  name: z.string().trim().min(1).max(200).optional(),
  /** The ID of a photo the learner uploaded with
   * `finalizeLearnerAvatarMediaUpload`. Null removes their photo. */
  avatarMediaId: z.string().nullable().optional(),
  bio: z.string().max(2_000).optional(),
  headline: z.string().trim().max(PROFILE_HEADLINE_MAX).optional(),
  location: z.string().trim().max(PROFILE_LOCATION_MAX).optional(),
  /** Replaces all of the learner's profile links. */
  links: z.array(profileLinkSchema).max(PROFILE_LINKS_MAX).optional(),
  emailUpdatesEnabled: z.boolean().optional(),
  /** The email updates switch's label as the learner saw it. */
  emailUpdatesWording: consentWordingSchema.optional(),
});

export const learnerMembershipSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  entityType: z.enum(["product", "community"]),
  entityId: z.string(),
  paymentPlanId: z.string().nullable(),
  status: z.enum([
    "active",
    "payment_failed",
    "expired",
    "pending",
    "rejected",
    "paused",
  ]),
  role: z.enum(["comment", "post", "moderate"]).nullable(),
  subscriptionId: z.string().nullable(),
  subscriptionMethod: z.string().nullable(),
  joiningReason: z.string(),
  rejectionReason: z.string().nullable(),
  isIncludedInPlan: z.boolean(),
});

export const progressSchema = z.object({
  lessonId: z.string(),
  membershipId: z.string(),
  startedAt: z.string(),
  completedAt: z.string(),
  courseCompleted: z.boolean(),
  certificateId: z.string().nullable(),
});
export const lessonProgressSchema = z.object({
  lessonId: z.string(),
  membershipId: z.string(),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
});
export const listLearnerProgressQuerySchema = z.object({
  productId: z.string().min(1),
});
export const certificateTemplateSchema = z.object({
  id: z.string(),
  schoolId: z.string(),
  name: z.string(),
  template: z.record(z.string(), z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const createCertificateTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  template: z.record(z.string(), z.string()).default({}),
});
export const updateCertificateTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  template: z.record(z.string(), z.string()).optional(),
});
export const certificateSchema = z.object({
  id: z.string(),
  verificationId: z.string(),
  schoolId: z.string(),
  productId: z.string(),
  learnerId: z.string(),
  learnerName: z.string(),
  productTitle: z.string(),
  issuedAt: z.string(),
  revokedAt: z.string().nullable(),
});
/** Public verification view: only what a verifier needs. Internal IDs of the
 * school, product and learner stay out because anyone with the link can read it. */
export const certificateVerificationSchema = certificateSchema
  .pick({
    id: true,
    verificationId: true,
    learnerName: true,
    productTitle: true,
    issuedAt: true,
  })
  .extend({
    schoolName: z.string(),
    title: z.string(),
    subtitle: z.string(),
    description: z.string(),
    signatureName: z.string(),
    signatureDesignation: z.string().nullable(),
    signatureImageUrl: z.string().url().nullable(),
    logoUrl: z.string().url().nullable(),
  });

/** Every public route names its school in the path; the API never selects a
 * school from the request host. */
export const publicSchoolPathParams = z.object({ schoolId: z.string().min(1).max(64) });
export const learnerEmailCodeBodySchema = z.object({
  email: z.string().email(),
});
export const learnerVerifyEmailCodeBodySchema = z.object({
  email: z.string().email(),
  code: z.string().regex(/^\d{6}$/),
});
export const learnerStartGoogleBodySchema = z.object({
  host: z.string().min(1).max(260),
  nonce: z.string().min(32).max(200),
  next: z.string().max(1000).optional(),
});
export const learnerStartSsoBodySchema = learnerStartGoogleBodySchema;
export const consumeSchoolAuthTicketBodySchema = z.object({
  ticket: z.string().min(1).max(200),
});
export const learnerIdentityLinkSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export const createLearnerDownloadLinkBodySchema = z.object({}).default({});
export const learnerDownloadLinkSchema = z.object({
  token: z.string().length(128),
  expiresAt: z.string().datetime(),
});

export const createSchoolBodySchema = z.object({
  name: schoolNameSchema,
  subdomain: z
    .string()
    .trim()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .refine((value) => !isReservedSubdomain(value), { message: "subdomain_reserved" }),
  locale: learnerLocaleSchema.default("en"),
  currency: z
    .string()
    .trim()
    .length(3)
    .transform((value) => value.toUpperCase())
    .default("USD"),
});

/** Checks whether a school address (subdomain) is free before it is taken. */
export const schoolSubdomainAvailabilityQuerySchema = z.object({
  subdomain: z.string().trim().max(63),
});
export const schoolSubdomainAvailabilitySchema = z.object({
  subdomain: z.string(),
  available: z.boolean(),
  /** Why it is unavailable: not a valid address, or already in use. */
  reason: z.enum(["invalid", "taken"]).nullable(),
  /** Free alternatives, only when `reason` is `taken`. */
  suggestions: z.array(z.string()),
});

/** Hosted only: starts the CourseLit plan checkout for an existing school. */
export const startSchoolBillingCheckoutBodySchema = z.object({
  plan: z.enum(["pro", "business"]),
  interval: z.enum(["month", "year"]),
  catalogRevision: z.number().int().positive(),
});
export const startSchoolBillingCheckoutResponseSchema = z.object({
  checkoutUrl: z.string(),
});

/** The school's CourseLit plan, for Settings > Plan. */
export const schoolBillingPlanSchema = z.object({
  /** A cardless CourseLit trial with Business features, not a paid plan. */
  courseLitTrial: z.boolean(),
  /** False when this deployment has no hosted billing. */
  billingAvailable: z.boolean(),
  plan: z.enum(["pro", "business"]).nullable(),
  interval: z.enum(["month", "year"]).nullable(),
  status: z.string().nullable(),
  amountMinor: z.number().int().nullable(),
  currency: z.string().nullable(),
  trialEndsAt: z.string().nullable(),
  currentPeriodEndsAt: z.string().nullable(),
  /** The plan stays active until this moment, even after cancelling. */
  paidThroughAt: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  pendingCheckout: z.boolean(),
  pendingPlanChange: z.boolean(),
  canCancel: z.boolean(),
  canResume: z.boolean(),
});
export const schoolBillingActionResponseSchema = z.object({
  plan: schoolBillingPlanSchema,
});

export const onboardingStepSchema = z.enum([
  "school",
  "offer",
  "build",
  "brand",
  "plan",
  "live",
]);
export const onboardingChecklistKeySchema = z.enum([
  "pay",
  "mail",
  "legal",
  "home",
  "domain",
  "ai",
  "learners",
  "welcome",
  "course",
  "team",
]);
export const schoolOnboardingSchema = z.object({
  status: z.enum(["in_progress", "complete"]),
  /** The step to resume the setup wizard at. */
  step: onboardingStepSchema,
  /** Wizard-owned JSON (the offer being built, brand choices, skipped steps). */
  draft: z.record(z.string(), z.unknown()),
  checklistHidden: z.boolean(),
  /** The owner asked not to be offered "Pick up where you left off?" again
   * for this school. */
  resumePromptHidden: z.boolean(),
  /** Each item is true only when the work is actually done. */
  checklist: z.array(
    z.object({ key: onboardingChecklistKeySchema, done: z.boolean() }),
  ),
  /** Hosted only: whether the school still needs a CourseLit plan to go live. */
  billing: z.object({
    required: z.boolean(),
    /** A paid plan, a running trial, or self-hosted: the school can go live. */
    entitled: z.boolean(),
    /**
     * A plan bought at checkout, paid or still in its checkout trial: what a
     * return from checkout confirms. A cardless CourseLit trial is not one.
     */
    paid: z.boolean(),
    trialEndsAt: z.string().nullable(),
  }),
  updatedAt: z.string(),
});
export const updateSchoolOnboardingBodySchema = z
  .object({
    status: z.enum(["in_progress", "complete"]).optional(),
    step: onboardingStepSchema.optional(),
    /** Shallow-merged into the stored draft. */
    draft: z.record(z.string(), z.unknown()).optional(),
    checklistHidden: z.boolean().optional(),
    resumePromptHidden: z.boolean().optional(),
    /** Marks a checklist item done that cannot be derived from data. */
    markDone: z.array(onboardingChecklistKeySchema).optional(),
  })
  .strict();

export const marketingPreferenceSchema = z.object({
  /** False when this installation doesn't send product news; don't ask then. */
  available: z.boolean(),
  answered: z.boolean(),
  subscribed: z.boolean(),
});
export type MarketingPreference = z.infer<typeof marketingPreferenceSchema>;

export const updateMarketingPreferenceBodySchema = z
  .object({ subscribed: z.boolean() })
  .strict();

/** An AI assistant (an OAuth client) the signed-in user connected over MCP. */
export const aiConnectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  connectedAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export const listAiConnectionsResponseSchema = z.object({
  /** The address to add to the assistant. */
  mcpUrl: z.string(),
  items: z.array(aiConnectionSchema),
});

export const billingOfferSchema = z.object({
  catalogKey: z.string(),
  plan: z.enum(["pro", "business"]),
  interval: z.enum(["month", "year"]),
  currency: z.string(),
  amountMinor: z.number().int(),
  trialDays: z.number().int(),
});

const planLimitValuesSchema = z.object({
  /** `null` is unlimited. */
  marketing_emails_month: z.number().int().nullable(),
  storage_bytes: z.number().int().nullable(),
  max_upload_bytes: z.number().int().nullable(),
});

export const billingCatalogSchema = z.object({
  catalogRevision: z.number().int().nullable(),
  currency: z.string().nullable(),
  checkoutAvailable: z.boolean(),
  offers: z.array(billingOfferSchema),
  /** What each plan, and a free trial of one, allows on this deployment;
   * null when nothing is sold. */
  limits: z
    .object({
      pro: planLimitValuesSchema,
      business: planLimitValuesSchema,
      trial: planLimitValuesSchema,
    })
    .nullable(),
});

export const createSchoolResponseSchema = schoolSchema.extend({
  checkoutUrl: z.string().optional(),
});

// Mailing-service objects (sequences, emails, templates) that CourseLit hands
// through unchanged, so only the fields CourseLit itself reads are named.
const mailServiceObjectSchema = z.object({}).passthrough();
const mailServiceListSchema = z.object({
  items: z.array(mailServiceObjectSchema),
  total: z.number().int().nonnegative(),
});
const mailTemplateListSchema = z.object({
  items: z.array(mailServiceObjectSchema),
});
/** Who sends the school's email. Without a working mailing team, school
 * email (receipts, notifications, access emails) goes out through the
 * platform's default sender and marketing email is unavailable. */
export const schoolEmailDeliverySchema = z.object({
  sender: z.enum(["school", "platform"]),
  integrationStatus: z.string().nullable(),
});
/** A postal address in parts; `country` is an ISO 3166-1 alpha-2 code. */
export const postalAddressSchema = z.object({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  region: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(20).optional(),
  country: z.string().regex(/^[A-Z]{2}$/),
});
export const mailingSettingsSchema = z
  .object({
    /** The postal address every marketing email's footer prints; null until
     * it is set. SendLit formats it into the footer text. */
    postalAddress: postalAddressSchema.nullable(),
    updatedAt: z.string().nullable().optional(),
  })
  .passthrough();
/**
 * What a save must send: anti-spam rules need a full postal address, so the
 * city is required here (#1174). Reads stay on `postalAddressSchema`, so an
 * address saved before this rule still loads.
 */
export const updatePostalAddressSchema = postalAddressSchema.extend({
  city: z.string().trim().min(1).max(100),
});
export const updateMailingSettingsBodySchema = z
  .object({ postalAddress: updatePostalAddressSchema })
  .strict();
/** How the storefront's newsletter signup forms subscribe people. */
export const newsletterSignupSettingsSchema = z.object({
  /** Email a confirmation link and subscribe only once it is clicked. */
  doubleOptIn: z.boolean(),
});
export type NewsletterSignupSettings = z.infer<typeof newsletterSignupSettingsSchema>;
export const updateNewsletterSignupSettingsBodySchema = z
  .object({ doubleOptIn: z.boolean() })
  .strict();
export const mailSequenceListQuerySchema = z.object({
  /** Broadcasts and sequences are listed separately. */
  type: z.enum(["broadcast", "sequence"]),
  status: z.string().optional(),
  search: z.string().optional(),
  /** Page number, from 1. `total` in the response counts every match. */
  page: z.coerce.number().int().min(1).max(100000).optional(),
  /** Items per page: 10 unless given, at most 50. */
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
export const mailSequenceSubscribersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const mailTemplateListQuerySchema = z.object({
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const createMailSequenceBodySchema = z
  .object({
    type: z.enum(["broadcast", "sequence"]),
    title: z.string().trim().max(200).optional(),
    templateId: z.string().optional(),
    deliverySource: z.unknown().optional(),
  })
  .passthrough();
export const updateMailSequenceBodySchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    triggerType: z.string().nullable().optional(),
    triggerData: z.string().nullable().optional(),
    triggerFilter: z.unknown().optional(),
    filter: contactFilterSetSchema
      .optional()
      .describe(
        'Audience: subscribed contacts matching this filter, in the format contact segments use, e.g. {"aggregator":"and","filters":[{"name":"tag","condition":"Has","value":"vip"}]}. An empty filters list means every subscribed contact.',
      ),
    excludeFilter: contactFilterSetSchema
      .nullable()
      .optional()
      .describe(
        "Contacts matching this filter are left out, even when they match filter. Same format as filter; null clears it.",
      ),
    emailsOrder: z.array(z.string()).optional(),
    /** Off leaves the "View in browser" link out of emails and takes down the
     * hosted copies behind links already sent. */
    viewInBrowser: z.boolean().optional(),
  })
  .passthrough();
export const createMailSequenceEmailBodySchema = z
  .object({
    subject: z.string().trim().min(1).max(500),
    templateId: z.string().min(1),
    delayHours: z.number().min(0).optional(),
  })
  .passthrough();
export const updateMailSequenceEmailBodySchema = z
  .object({
    subject: z.string().trim().min(1).max(500).optional(),
    templateId: z.string().optional(),
    delayHours: z.number().min(0).optional(),
    delayInMillis: z.number().min(0).optional(),
    content: z.unknown().optional(),
    published: z.boolean().optional(),
  })
  .passthrough();
export const sendMailSequenceTestEmailBodySchema = z.object({
  to: z.array(z.string().email()).min(1).max(5).optional(),
});
export const mailTemplateBodySchema = z
  .object({
    name: z.string().trim().max(200).optional(),
    title: z.string().trim().max(200).optional(),
    content: z
      .object({
        style: z.record(z.unknown()).optional(),
        meta: z.record(z.unknown()).optional(),
        content: z.unknown(),
      })
      .optional(),
    thumbnail: z.string().optional(),
    purpose: z.enum(["marketing", "transactional"]).optional(),
  })
  .passthrough();

export const contract = c.router({
  health: {
    method: "GET",
    path: "/health",
    responses: { 200: healthResponseSchema },
    summary: "Liveness",
  },
  ready: {
    method: "GET",
    path: "/ready",
    responses: { 200: readinessResponseSchema, 503: readinessResponseSchema },
    summary: "Readiness",
  },
  getCommunity: {
    method: "GET",
    path: "/v1/communities/:communityId",
    pathParams: z.object({ communityId: z.string() }),
    responses: {
      200: communitySchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getSalesPage: {
    method: "GET",
    path: "/v1/sales-pages/:resourceType/:resourceId",
    pathParams: z.object({
      resourceType: z.enum(["product", "community"]),
      resourceId: z.string(),
    }),
    responses: {
      200: salesPageSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunity: {
    method: "PATCH",
    path: "/v1/communities/:communityId",
    pathParams: z.object({ communityId: z.string() }),
    body: updateCommunityBodySchema,
    responses: {
      200: communitySchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  deleteCommunity: {
    method: "DELETE",
    path: "/v1/communities/:communityId",
    pathParams: z.object({ communityId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityDirectorySettings: {
    method: "GET",
    path: "/v1/communities/:communityId/directory",
    pathParams: z.object({ communityId: z.string() }),
    summary: "The community's member directory settings and profile fields",
    responses: {
      200: communityDirectorySettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityDirectorySettings: {
    method: "PATCH",
    path: "/v1/communities/:communityId/directory",
    pathParams: z.object({ communityId: z.string() }),
    body: updateCommunityDirectorySettingsBodySchema,
    summary:
      "Turn the member directory on or off, choose who may filter it by plan, and set the profile fields",
    responses: {
      200: communityDirectorySettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityWelcomeSettings: {
    method: "GET",
    path: "/v1/communities/:communityId/welcome",
    pathParams: z.object({ communityId: z.string() }),
    summary: "The community's welcome message and getting-started checklist setting",
    responses: {
      200: communityWelcomeSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityWelcomeSettings: {
    method: "PATCH",
    path: "/v1/communities/:communityId/welcome",
    pathParams: z.object({ communityId: z.string() }),
    body: updateCommunityWelcomeSettingsBodySchema,
    summary:
      "Set the welcome message new members see and are emailed, and turn the getting-started checklist on or off",
    responses: {
      200: communityWelcomeSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityMessagingSettings: {
    method: "GET",
    path: "/v1/communities/:communityId/messaging",
    pathParams: z.object({ communityId: z.string() }),
    summary: "Whether members can send each other direct messages, and whom they may message",
    responses: {
      200: communityMessagingSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityMessagingSettings: {
    method: "PATCH",
    path: "/v1/communities/:communityId/messaging",
    pathParams: z.object({ communityId: z.string() }),
    body: updateCommunityMessagingSettingsBodySchema,
    summary:
      "Turn direct messages between members on or off, and choose whether members may message everyone or only the team",
    responses: {
      200: communityMessagingSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityAnalytics: {
    method: "GET",
    path: "/v1/communities/:communityId/analytics",
    pathParams: z.object({ communityId: z.string() }),
    query: communityAnalyticsQuerySchema,
    summary:
      "Community health: active members, posts and comments, top spaces, joins and leaves, revenue and MRR",
    responses: {
      200: communityAnalyticsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityGamificationSettings: {
    method: "GET",
    path: "/v1/communities/:communityId/gamification",
    pathParams: z.object({ communityId: z.string() }),
    summary: "The community's gamification switch and point values",
    responses: {
      200: communityGamificationSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityGamificationSettings: {
    method: "PATCH",
    path: "/v1/communities/:communityId/gamification",
    pathParams: z.object({ communityId: z.string() }),
    body: updateCommunityGamificationSettingsBodySchema,
    summary:
      "Turn points, leaderboards, streaks and challenges on or off, and set what each activity is worth",
    responses: {
      200: communityGamificationSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityLeaderboard: {
    method: "GET",
    path: "/v1/communities/:communityId/leaderboard",
    pathParams: z.object({ communityId: z.string() }),
    query: communityLeaderboardQuerySchema,
    summary: "The community's top members by points this week, this month or of all time",
    responses: {
      200: communityLeaderboardSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCommunityChallenges: {
    method: "GET",
    path: "/v1/communities/:communityId/challenges",
    pathParams: z.object({ communityId: z.string() }),
    summary: "The community's challenges, latest starting first",
    responses: {
      200: z.object({ items: z.array(communityChallengeSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createCommunityChallenge: {
    method: "POST",
    path: "/v1/communities/:communityId/challenges",
    pathParams: z.object({ communityId: z.string() }),
    body: createCommunityChallengeBodySchema,
    summary: "Create a time-boxed challenge: N posts or comments, optionally in one space",
    responses: {
      201: communityChallengeSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityChallenge: {
    method: "PATCH",
    path: "/v1/communities/:communityId/challenges/:challengeId",
    pathParams: z.object({ communityId: z.string(), challengeId: z.string() }),
    body: updateCommunityChallengeBodySchema,
    summary: "Change a challenge's title, description, dates, goal, space or bonus",
    responses: {
      200: communityChallengeSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteCommunityChallenge: {
    method: "DELETE",
    path: "/v1/communities/:communityId/challenges/:challengeId",
    pathParams: z.object({ communityId: z.string(), challengeId: z.string() }),
    summary: "Delete a challenge; bonus points already awarded stay",
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCommunityMembers: {
    method: "GET",
    path: "/v1/communities/:communityId/members",
    pathParams: z.object({ communityId: z.string() }),
    query: communityMembershipListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(communityMembershipSchema),
        nextCursor: z.string().nullable(),
        /** On the first page: how many members have each status, for the search. */
        statusCounts: communityMemberStatusCountsSchema.optional(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  exportCommunityMembers: {
    method: "GET",
    path: "/v1/communities/:communityId/members/export",
    pathParams: z.object({ communityId: z.string() }),
    query: communityMembersExportQuerySchema,
    responses: {
      200: communityMembersExportSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  bulkUpdateCommunityMembers: {
    method: "POST",
    path: "/v1/communities/:communityId/members/bulk",
    pathParams: z.object({ communityId: z.string() }),
    body: bulkUpdateCommunityMembersBodySchema,
    responses: {
      200: bulkUpdateCommunityMembersResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  inviteCommunityMember: {
    method: "POST",
    path: "/v1/communities/:communityId/members",
    pathParams: z.object({ communityId: z.string() }),
    body: inviteCommunityMemberBodySchema,
    responses: {
      201: communityMembershipSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityMembership: {
    method: "PATCH",
    path: "/v1/community-memberships/:membershipId",
    pathParams: z.object({ membershipId: z.string() }),
    body: updateCommunityMembershipBodySchema,
    responses: {
      200: communityMembershipSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  banCommunityMember: {
    method: "POST",
    path: "/v1/community-memberships/:membershipId/ban",
    pathParams: z.object({ membershipId: z.string() }),
    body: banCommunityMemberBodySchema,
    summary:
      "Ban a community member, or suspend them for a number of days, optionally removing their posts and comments",
    responses: {
      200: communityModerationResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  unbanCommunityMember: {
    method: "POST",
    path: "/v1/community-memberships/:membershipId/unban",
    pathParams: z.object({ membershipId: z.string() }),
    body: communityModerationReasonBodySchema,
    summary: "Lift a community member's ban or suspension",
    responses: {
      200: communityModerationResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  muteCommunityMember: {
    method: "POST",
    path: "/v1/community-memberships/:membershipId/mute",
    pathParams: z.object({ membershipId: z.string() }),
    body: muteCommunityMemberBodySchema,
    summary: "Mute a community member: they can read but not post, comment or react",
    responses: {
      200: communityModerationResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  unmuteCommunityMember: {
    method: "POST",
    path: "/v1/community-memberships/:membershipId/unmute",
    pathParams: z.object({ membershipId: z.string() }),
    body: communityModerationReasonBodySchema,
    summary: "Unmute a community member",
    responses: {
      200: communityModerationResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  removeCommunityMemberContent: {
    method: "POST",
    path: "/v1/community-memberships/:membershipId/remove-content",
    pathParams: z.object({ membershipId: z.string() }),
    body: communityModerationReasonBodySchema,
    summary: "Remove all of a community member's posts and comments in the community",
    responses: {
      200: communityModerationResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listCommunityMemberModeration: {
    method: "GET",
    path: "/v1/community-memberships/:membershipId/moderation",
    pathParams: z.object({ membershipId: z.string() }),
    summary: "A community member's moderation history, newest first",
    responses: {
      200: z.object({ items: z.array(communityModerationEventSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCommunityPosts: {
    method: "GET",
    path: "/v1/communities/:communityId/posts",
    pathParams: z.object({ communityId: z.string() }),
    query: communityPostListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(communityPostListItemSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityPost: {
    method: "PATCH",
    path: "/v1/community-posts/:postId",
    pathParams: z.object({ postId: z.string() }),
    body: updateCommunityPostBodySchema,
    responses: {
      200: communityPostSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteCommunityPost: {
    method: "DELETE",
    path: "/v1/community-posts/:postId",
    pathParams: z.object({ postId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCommunityComments: {
    method: "GET",
    path: "/v1/community-posts/:postId/comments",
    pathParams: z.object({ postId: z.string() }),
    query: communityCommentListQuerySchema,
    responses: {
      200: communityCommentPageSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityComment: {
    method: "PATCH",
    path: "/v1/community-comments/:commentId",
    pathParams: z.object({ commentId: z.string() }),
    body: updateCommunityCommentBodySchema,
    responses: {
      200: communityCommentSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteCommunityComment: {
    method: "DELETE",
    path: "/v1/community-comments/:commentId",
    pathParams: z.object({ commentId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCommunityReports: {
    method: "GET",
    path: "/v1/communities/:communityId/reports",
    pathParams: z.object({ communityId: z.string() }),
    query: communityStatusQuerySchema,
    responses: {
      200: z.object({
        items: z.array(communityReportSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listProductDiscussionReports: {
    method: "GET",
    path: "/v1/products/:productId/discussion-reports",
    pathParams: z.object({ productId: z.string() }),
    query: communityStatusQuerySchema,
    responses: {
      200: z.object({
        items: z.array(communityReportSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityReport: {
    method: "PATCH",
    path: "/v1/community-reports/:reportId",
    pathParams: z.object({ reportId: z.string() }),
    body: updateCommunityReportBodySchema,
    responses: {
      200: communityReportSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerCommunities: {
    method: "GET",
    path: "/v1/learner/communities",
    query: communityListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(learnerCommunityMembershipSchema),
        nextCursor: z.string().nullable(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listEvents: {
    method: "GET",
    path: "/v1/events",
    query: listEventsQuerySchema,
    responses: {
      200: z.object({ items: z.array(eventSchema), nextCursor: z.string().nullable() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createEvent: {
    method: "POST",
    path: "/v1/events",
    body: createEventBodySchema,
    responses: {
      201: eventSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getEvent: {
    method: "GET",
    path: "/v1/events/:eventId",
    pathParams: z.object({ eventId: z.string() }),
    responses: {
      200: eventSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateEvent: {
    method: "PATCH",
    path: "/v1/events/:eventId",
    pathParams: z.object({ eventId: z.string() }),
    body: updateEventBodySchema,
    responses: {
      200: eventSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  publishEvent: {
    method: "POST",
    path: "/v1/events/:eventId/publish",
    pathParams: z.object({ eventId: z.string() }),
    body: c.noBody(),
    responses: {
      200: eventSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  cancelEvent: {
    method: "POST",
    path: "/v1/events/:eventId/cancel",
    pathParams: z.object({ eventId: z.string() }),
    body: c.noBody(),
    responses: {
      200: eventSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteEvent: {
    method: "DELETE",
    path: "/v1/events/:eventId",
    pathParams: z.object({ eventId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listEventRsvps: {
    method: "GET",
    path: "/v1/events/:eventId/rsvps",
    pathParams: z.object({ eventId: z.string() }),
    query: listEventRsvpsQuerySchema,
    responses: {
      200: z.object({ items: z.array(eventRsvpSchema), nextCursor: z.string().nullable() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listSpaces: {
    method: "GET",
    path: "/v1/spaces",
    responses: {
      200: z.object({ items: z.array(spaceSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createSpace: {
    method: "POST",
    path: "/v1/spaces",
    body: createSpaceBodySchema,
    responses: {
      201: spaceSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getSpace: {
    method: "GET",
    path: "/v1/spaces/:spaceId",
    pathParams: z.object({ spaceId: z.string() }),
    responses: {
      200: spaceSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateSpace: {
    method: "PATCH",
    path: "/v1/spaces/:spaceId",
    pathParams: z.object({ spaceId: z.string() }),
    body: updateSpaceBodySchema,
    responses: {
      200: spaceSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  orderSpaces: {
    method: "PUT",
    path: "/v1/spaces/order",
    body: orderSpacesBodySchema,
    responses: {
      200: z.object({ items: z.array(spaceSchema) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  deleteSpace: {
    method: "DELETE",
    path: "/v1/spaces/:spaceId",
    pathParams: z.object({ spaceId: z.string() }),
    body: deleteSpaceBodySchema,
    responses: {
      200: z.object({ id: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createSpacePost: {
    method: "POST",
    path: "/v1/spaces/:spaceId/posts",
    pathParams: z.object({ spaceId: z.string() }),
    body: createSpacePostBodySchema,
    responses: {
      201: communityPostSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCommunityPostDrafts: {
    method: "GET",
    path: "/v1/community-post-drafts",
    query: listCommunityPostDraftsQuerySchema,
    responses: {
      200: z.object({ items: z.array(communityPostDraftSchema) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createCommunityPostDraft: {
    method: "POST",
    path: "/v1/community-post-drafts",
    body: createCommunityPostDraftBodySchema,
    responses: {
      201: communityPostDraftSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCommunityPostDraft: {
    method: "GET",
    path: "/v1/community-post-drafts/:draftId",
    pathParams: z.object({ draftId: z.string() }),
    responses: {
      200: communityPostDraftSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCommunityPostDraft: {
    method: "PATCH",
    path: "/v1/community-post-drafts/:draftId",
    pathParams: z.object({ draftId: z.string() }),
    body: updateCommunityPostDraftBodySchema,
    responses: {
      200: communityPostDraftSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteCommunityPostDraft: {
    method: "DELETE",
    path: "/v1/community-post-drafts/:draftId",
    pathParams: z.object({ draftId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  scheduleCommunityPostDraft: {
    method: "POST",
    path: "/v1/community-post-drafts/:draftId/schedule",
    pathParams: z.object({ draftId: z.string() }),
    body: scheduleCommunityPostDraftBodySchema,
    responses: {
      200: communityPostDraftSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  unscheduleCommunityPostDraft: {
    method: "POST",
    path: "/v1/community-post-drafts/:draftId/unschedule",
    pathParams: z.object({ draftId: z.string() }),
    body: c.noBody(),
    responses: {
      200: communityPostDraftSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  publishCommunityPostDraft: {
    method: "POST",
    path: "/v1/community-post-drafts/:draftId/publish",
    pathParams: z.object({ draftId: z.string() }),
    body: c.noBody(),
    responses: {
      201: communityPostSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerSpaces: {
    method: "GET",
    path: "/v1/learner/spaces",
    responses: {
      200: z.object({
        items: z.array(learnerSpaceSchema),
        /** Spaces the member's plan doesn't open, listed so they can upgrade. */
        locked: z.array(lockedLearnerSpaceSchema),
      }),
      401: platformErrorSchema,
    },
  },
  followLearnerSpace: {
    method: "PUT",
    path: "/v1/learner/spaces/:spaceId/follow",
    pathParams: z.object({ spaceId: z.string() }),
    body: c.noBody(),
    responses: {
      200: z.object({ followed: z.literal(true) }),
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  unfollowLearnerSpace: {
    method: "DELETE",
    path: "/v1/learner/spaces/:spaceId/follow",
    pathParams: z.object({ spaceId: z.string() }),
    responses: {
      200: z.object({ followed: z.literal(false) }),
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createLearnerSpacePost: {
    method: "POST",
    path: "/v1/learner/spaces/:spaceId/posts",
    pathParams: z.object({ spaceId: z.string() }),
    body: createSpacePostBodySchema,
    responses: {
      201: z.object({
        id: z.string(),
        spaceId: z.string(),
        title: z.string(),
        content: z.string(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerSpacePost: {
    method: "GET",
    path: "/v1/learner/spaces/:spaceId/posts/:postId",
    pathParams: z.object({ spaceId: z.string(), postId: z.string() }),
    responses: {
      200: learnerFeedPostSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerEvents: {
    method: "GET",
    path: "/v1/learner/events",
    query: learnerEventListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(learnerEventSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  getLearnerEvent: {
    method: "GET",
    path: "/v1/learner/events/:eventId",
    pathParams: z.object({ eventId: z.string() }),
    responses: {
      200: learnerEventSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  setLearnerEventRsvp: {
    method: "PUT",
    path: "/v1/learner/events/:eventId/rsvp",
    pathParams: z.object({ eventId: z.string() }),
    body: setEventRsvpBodySchema,
    responses: {
      200: learnerEventSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerEventCalendar: {
    method: "GET",
    path: "/v1/learner/events/:eventId/calendar",
    pathParams: z.object({ eventId: z.string() }),
    responses: {
      200: eventCalendarFileSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerFeed: {
    method: "GET",
    path: "/v1/learner/feed",
    query: learnerFeedQuerySchema,
    summary:
      "The learner's feed, by latest activity, newest or top posts, with what is new since their last visit",
    responses: {
      200: z.object({
        items: z.array(learnerFeedItemSchema),
        nextCursor: z.string().nullable(),
        banner: z.string(),
        /** What "new" is measured from; null before the first visit. */
        lastSeenAt: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  markLearnerFeedSeen: {
    method: "POST",
    path: "/v1/learner/feed/seen",
    body: markLearnerFeedSeenBodySchema,
    summary:
      "Records that the learner looked at their home feed or a space's feed, so later posts and comments show as new",
    responses: {
      200: z.object({ seenAt: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  searchLearnerFeed: {
    method: "GET",
    path: "/v1/learner/feed/search",
    query: learnerFeedSearchQuerySchema,
    summary:
      "Searches post titles, bodies and comments in the spaces the learner can open",
    responses: {
      200: z.object({
        items: z.array(learnerFeedSearchResultSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerSavedPosts: {
    method: "GET",
    path: "/v1/learner/saved-posts",
    query: learnerSavedPostsQuerySchema,
    summary:
      "The posts the learner saved, newest saved first; posts they can no longer open are left out",
    responses: {
      200: z.object({
        items: z.array(learnerSavedPostSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  saveLearnerCommunityPost: {
    method: "PUT",
    path: "/v1/learner/community-posts/:postId/save",
    pathParams: z.object({ postId: z.string() }),
    body: c.noBody(),
    summary: "Saves a post to the learner's saved list; saving it again changes nothing",
    responses: {
      200: z.object({ saved: z.literal(true) }),
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  unsaveLearnerCommunityPost: {
    method: "DELETE",
    path: "/v1/learner/community-posts/:postId/save",
    pathParams: z.object({ postId: z.string() }),
    summary: "Removes a post from the learner's saved list",
    responses: {
      200: z.object({ saved: z.literal(false) }),
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerConversations: {
    method: "GET",
    path: "/v1/learner/conversations",
    query: learnerConversationListQuerySchema,
    summary:
      "The learner's direct conversations, latest message first; `enabled` is false while the community has direct messages off",
    responses: {
      200: z.object({
        enabled: z.boolean(),
        items: z.array(learnerConversationSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getLearnerUnreadMessages: {
    method: "GET",
    path: "/v1/learner/unread-messages",
    summary:
      "How many of the learner's conversations have messages they haven't read, and whether direct messages are open to them",
    responses: {
      200: z.object({
        /** Direct messages are on and the learner is a member or on the team. */
        enabled: z.boolean(),
        unread: z.number().int(),
      }),
      401: platformErrorSchema,
    },
  },
  startLearnerConversation: {
    method: "POST",
    path: "/v1/learner/conversations",
    body: startLearnerConversationBodySchema,
    summary:
      "Opens the learner's conversation with a member, starting it if they may message them; nobody is told until a message is sent",
    responses: {
      200: learnerConversationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerConversation: {
    method: "GET",
    path: "/v1/learner/conversations/:conversationId",
    pathParams: z.object({ conversationId: z.string() }),
    summary: "One of the learner's conversations, with whether they can write in it",
    responses: {
      200: learnerConversationSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerDirectMessages: {
    method: "GET",
    path: "/v1/learner/conversations/:conversationId/messages",
    pathParams: z.object({ conversationId: z.string() }),
    query: learnerDirectMessageListQuerySchema,
    summary: "Messages in one of the learner's conversations, newest first",
    responses: {
      200: z.object({
        items: z.array(learnerDirectMessageSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  sendLearnerDirectMessage: {
    method: "POST",
    path: "/v1/learner/conversations/:conversationId/messages",
    pathParams: z.object({ conversationId: z.string() }),
    body: sendLearnerDirectMessageBodySchema,
    summary:
      "Sends a message in one of the learner's conversations; the other person is notified as their settings allow",
    responses: {
      201: learnerDirectMessageSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  markLearnerConversationRead: {
    method: "POST",
    path: "/v1/learner/conversations/:conversationId/read",
    pathParams: z.object({ conversationId: z.string() }),
    body: c.noBody(),
    summary: "Marks every message in one of the learner's conversations read",
    responses: {
      200: z.object({ unreadCount: z.literal(0) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  reportLearnerDirectMessage: {
    method: "POST",
    path: "/v1/learner/direct-messages/:messageId/report",
    pathParams: z.object({ messageId: z.string() }),
    body: reportLearnerDirectMessageBodySchema,
    summary:
      "Reports a message the learner received to the community's moderators, who see only that message",
    responses: {
      201: z.object({ reported: z.literal(true) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  blockLearnerMember: {
    method: "PUT",
    path: "/v1/learner/blocked-members/:memberId",
    pathParams: z.object({ memberId: z.string() }),
    body: c.noBody(),
    summary:
      "Blocks a member: neither can message the other until the learner unblocks them. Nobody is told",
    responses: {
      200: z.object({ blocked: z.literal(true) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  unblockLearnerMember: {
    method: "DELETE",
    path: "/v1/learner/blocked-members/:memberId",
    pathParams: z.object({ memberId: z.string() }),
    summary: "Unblocks a member the learner blocked",
    responses: {
      200: z.object({ blocked: z.literal(false) }),
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerCommunity: {
    method: "GET",
    path: "/v1/learner/communities/:communityId",
    pathParams: z.object({ communityId: z.string() }),
    responses: {
      200: communitySchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerCommunityMembers: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/members",
    pathParams: z.object({ communityId: z.string() }),
    query: communityDirectoryQuerySchema,
    summary:
      "The community's member directory: members who chose to show in it, and the school's team",
    responses: {
      200: communityDirectorySchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerCommunityMember: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/members/:memberId",
    pathParams: z.object({ communityId: z.string(), memberId: z.string() }),
    summary: "A member's profile, when they show in the community's directory",
    responses: {
      200: communityMemberProfileSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  moderateLearnerCommunityMember: {
    method: "POST",
    path: "/v1/learner/communities/:communityId/members/:memberId/moderation",
    pathParams: z.object({ communityId: z.string(), memberId: z.string() }),
    body: moderateLearnerCommunityMemberBodySchema,
    summary:
      "A community moderator bans, suspends, mutes or lifts that from a member, or removes their posts and comments",
    responses: {
      200: communityModerationResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getLearnerCommunityProfile: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/profile",
    pathParams: z.object({ communityId: z.string() }),
    summary: "The signed-in learner's directory choice and profile field answers",
    responses: {
      200: learnerCommunityProfileSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateLearnerCommunityProfile: {
    method: "PATCH",
    path: "/v1/learner/communities/:communityId/profile",
    pathParams: z.object({ communityId: z.string() }),
    body: updateLearnerCommunityProfileBodySchema,
    summary: "Choose whether to show in the member directory, and answer profile fields",
    responses: {
      200: learnerCommunityProfileSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerCommunityWelcome: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/welcome",
    pathParams: z.object({ communityId: z.string() }),
    summary:
      "The signed-in member's welcome message and getting-started checklist progress",
    responses: {
      200: learnerCommunityWelcomeSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateLearnerCommunityWelcome: {
    method: "PATCH",
    path: "/v1/learner/communities/:communityId/welcome",
    pathParams: z.object({ communityId: z.string() }),
    body: updateLearnerCommunityWelcomeBodySchema,
    summary: "Close the welcome message or dismiss the getting-started checklist",
    responses: {
      200: learnerCommunityWelcomeSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerCommunityGamification: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/gamification",
    pathParams: z.object({ communityId: z.string() }),
    summary:
      "The signed-in member's points, rank and streak, this week's top members and the open challenges",
    responses: {
      200: learnerCommunityGamificationSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerCommunityLeaderboard: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/leaderboard",
    pathParams: z.object({ communityId: z.string() }),
    query: communityLeaderboardQuerySchema,
    summary:
      "The community's leaderboard; members who don't show in the directory appear as hidden",
    responses: {
      200: learnerLeaderboardSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  joinLearnerCommunityChallenge: {
    method: "PUT",
    path: "/v1/learner/communities/:communityId/challenges/:challengeId/participation",
    pathParams: z.object({ communityId: z.string(), challengeId: z.string() }),
    body: c.noBody(),
    summary: "Join a challenge that hasn't ended; joining again changes nothing",
    responses: {
      200: learnerCommunityChallengeSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  leaveLearnerCommunityChallenge: {
    method: "DELETE",
    path: "/v1/learner/communities/:communityId/challenges/:challengeId/participation",
    pathParams: z.object({ communityId: z.string(), challengeId: z.string() }),
    summary: "Leave a challenge the member hasn't completed",
    responses: {
      200: learnerCommunityChallengeSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getLearnerCommunityPost: {
    method: "GET",
    path: "/v1/learner/community-posts/:postId",
    pathParams: z.object({ postId: z.string() }),
    responses: {
      200: communityPostSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateLearnerCommunityPost: {
    method: "PATCH",
    path: "/v1/learner/community-posts/:postId",
    pathParams: z.object({ postId: z.string() }),
    body: updateLearnerCommunityPostBodySchema,
    summary:
      "Edit your own post, or move it to another space you can post in; moderators pin posts and turn comments off",
    responses: {
      200: communityPostSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteLearnerCommunityPost: {
    method: "DELETE",
    path: "/v1/learner/community-posts/:postId",
    pathParams: z.object({ postId: z.string() }),
    summary: "Delete your own post (moderators delete any post in spaces they moderate)",
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerCommunityComments: {
    method: "GET",
    path: "/v1/learner/community-posts/:postId/comments",
    pathParams: z.object({ postId: z.string() }),
    query: communityCommentListQuerySchema,
    responses: {
      200: communityCommentPageSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createLearnerCommunityComment: {
    method: "POST",
    path: "/v1/learner/community-posts/:postId/comments",
    pathParams: z.object({ postId: z.string() }),
    body: createCommunityCommentBodySchema,
    responses: {
      201: communityCommentSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateLearnerCommunityComment: {
    method: "PATCH",
    path: "/v1/learner/community-comments/:commentId",
    pathParams: z.object({ commentId: z.string() }),
    body: updateCommunityCommentBodySchema,
    responses: {
      200: communityCommentSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteLearnerCommunityComment: {
    method: "DELETE",
    path: "/v1/learner/community-comments/:commentId",
    pathParams: z.object({ commentId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  authorizeLearnerCommunityMediaUpload: {
    method: "POST",
    path: "/v1/learner/community-media/upload-authorizations",
    body: learnerCommunityMediaAuthorizationBodySchema,
    responses: {
      201: mediaUploadAuthorizationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  finalizeLearnerCommunityMediaUpload: {
    method: "POST",
    path: "/v1/learner/community-media",
    body: learnerCommunityMediaFinalizeBodySchema,
    responses: {
      201: mediaSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  authorizeLearnerAvatarMediaUpload: {
    method: "POST",
    path: "/v1/learner/profile-media/upload-authorizations",
    body: learnerAvatarMediaAuthorizationBodySchema,
    responses: {
      201: mediaUploadAuthorizationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  finalizeLearnerAvatarMediaUpload: {
    method: "POST",
    path: "/v1/learner/profile-media",
    body: learnerAvatarMediaFinalizeBodySchema,
    responses: {
      201: mediaSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listLearnerCommunityMedia: {
    method: "GET",
    path: "/v1/learner/community-media",
    query: learnerCommunityMediaListQuerySchema,
    responses: {
      200: z.object({ items: z.array(mediaSchema), nextCursor: z.string().nullable() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  listLearnerMentionSuggestions: {
    method: "GET",
    path: "/v1/learner/mention-suggestions",
    query: mentionSuggestionsQuerySchema,
    summary:
      "People to @mention in a post or comment: those whose names the learner can already see in the community",
    responses: {
      200: mentionSuggestionsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  searchLearnerGifs: {
    method: "GET",
    path: "/v1/learner/gifs",
    query: learnerGifSearchQuerySchema,
    summary: "Search GIFs for a community post; lists trending GIFs without a query",
    responses: {
      200: learnerGifSearchResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      502: platformErrorSchema,
    },
  },
  toggleLearnerCommunityReaction: {
    method: "POST",
    path: "/v1/learner/communities/:communityId/reactions",
    pathParams: z.object({ communityId: z.string() }),
    body: communityReactionBodySchema,
    responses: {
      200: z.object({
        active: z.boolean(),
        emoji: z.string(),
        entityId: z.string(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  voteLearnerCommunityPoll: {
    method: "PUT",
    path: "/v1/learner/community-posts/:postId/poll/vote",
    pathParams: z.object({ postId: z.string() }),
    body: voteCommunityPollBodySchema,
    summary: "Vote in a post's poll, change your vote, or take it back (no options)",
    responses: {
      200: z.object({ poll: communityPollSchema }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  toggleLearnerCommunityPostSubscription: {
    method: "POST",
    path: "/v1/learner/community-posts/:postId/subscription",
    pathParams: z.object({ postId: z.string() }),
    body: communitySubscriptionBodySchema,
    responses: {
      200: z.object({ subscribed: z.boolean() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createLearnerCommunityReport: {
    method: "POST",
    path: "/v1/learner/communities/:communityId/reports",
    pathParams: z.object({ communityId: z.string() }),
    body: createCommunityReportBodySchema,
    responses: {
      201: communityReportSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listLearnerNotifications: {
    method: "GET",
    path: "/v1/learner/notifications",
    query: notificationListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(notificationSchema),
        nextCursor: z.string().nullable(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getSupportChatSettings: {
    method: "GET",
    path: "/v1/support/chat",
    responses: {
      200: supportChatSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createSupportSession: {
    method: "POST",
    path: "/v1/support/sessions",
    body: createSupportSessionBodySchema,
    responses: {
      201: supportSessionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listAdminNotifications: {
    method: "GET",
    path: "/v1/notifications",
    query: notificationListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(notificationSchema),
        nextCursor: z.string().nullable(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listLearnerNotificationPreferences: {
    method: "GET",
    path: "/v1/learner/notification-preferences",
    responses: {
      200: z.object({ items: z.array(notificationPreferenceSchema) }),
      401: platformErrorSchema,
    },
  },
  updateLearnerNotificationPreference: {
    method: "PATCH",
    path: "/v1/learner/notification-preferences/:type",
    pathParams: z.object({ type: notificationPreferenceTypeSchema }),
    body: updateNotificationPreferenceBodySchema,
    responses: {
      200: notificationPreferenceSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  getLearnerNotificationSettings: {
    method: "GET",
    path: "/v1/learner/notification-settings",
    summary: "Whether the learner's community emails arrive instantly or as a daily digest",
    responses: {
      200: learnerNotificationSettingsSchema,
      401: platformErrorSchema,
    },
  },
  updateLearnerNotificationSettings: {
    method: "PATCH",
    path: "/v1/learner/notification-settings",
    summary: "Choose instant community emails or one daily digest",
    body: updateLearnerNotificationSettingsBodySchema,
    responses: {
      200: learnerNotificationSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  markLearnerNotificationRead: {
    method: "PATCH",
    path: "/v1/learner/notifications/:notificationId/read",
    pathParams: z.object({ notificationId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: notificationSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  markAllLearnerNotificationsRead: {
    method: "POST",
    path: "/v1/learner/notifications/read-all",
    body: z.object({}).default({}),
    responses: {
      200: z.object({ updated: z.boolean() }),
      401: platformErrorSchema,
    },
  },
  getLearnerPushConfig: {
    method: "GET",
    path: "/v1/learner/push-subscriptions/config",
    summary: "Whether push notifications are available, and the key to subscribe with",
    responses: {
      200: learnerPushConfigSchema,
      401: platformErrorSchema,
    },
  },
  createLearnerPushSubscription: {
    method: "POST",
    path: "/v1/learner/push-subscriptions",
    summary:
      "Send the signed-in learner's notifications to this browser as push notifications",
    body: learnerPushSubscriptionBodySchema,
    responses: {
      201: z.object({ subscribed: z.literal(true) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  removeLearnerPushSubscription: {
    method: "POST",
    path: "/v1/learner/push-subscriptions/remove",
    summary: "Stop push notifications to this browser",
    body: removeLearnerPushSubscriptionBodySchema,
    responses: {
      200: z.object({ subscribed: z.literal(false) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  markAdminNotificationRead: {
    method: "PATCH",
    path: "/v1/notifications/:notificationId/read",
    pathParams: z.object({ notificationId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: notificationSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  markAllAdminNotificationsRead: {
    method: "POST",
    path: "/v1/notifications/read-all",
    body: z.object({}).default({}),
    responses: {
      200: z.object({ updated: z.boolean() }),
      401: platformErrorSchema,
    },
  },
  listLearnerProducts: {
    method: "GET",
    path: "/v1/learner/products",
    responses: {
      200: z.object({ items: z.array(learnerProductSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  cancelLearnerProductSubscription: {
    method: "POST",
    path: "/v1/learner/products/:productId/subscription/cancel",
    pathParams: z.object({ productId: z.string() }),
    body: z.object({}).default({}),
    summary:
      "Stop renewing the learner's subscription for a product. Access continues until the paid period ends.",
    responses: {
      200: productSubscriptionSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  leaveLearnerCommunity: {
    method: "POST",
    path: "/v1/learner/communities/:communityId/leave",
    pathParams: z.object({ communityId: z.string() }),
    body: leaveCommunityBodySchema,
    responses: {
      200: leaveCommunityResponseSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listLearnerCommunityPlans: {
    method: "GET",
    path: "/v1/learner/communities/:communityId/plans",
    pathParams: z.object({ communityId: z.string() }),
    responses: {
      200: z.object({ items: z.array(communityPaymentPlanSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  startLearnerCommunityCheckout: {
    method: "POST",
    path: "/v1/learner/communities/:communityId/checkout",
    pathParams: z.object({ communityId: z.string() }),
    body: createLearnerCommunityCheckoutBodySchema,
    responses: {
      201: communityCheckoutSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getLearnerCommunityCheckout: {
    method: "GET",
    path: "/v1/learner/community-checkouts/:checkoutId",
    pathParams: z.object({ checkoutId: z.string() }),
    responses: {
      200: communityCheckoutSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listProducts: {
    method: "GET",
    path: "/v1/products",
    query: listProductsQuerySchema,
    responses: {
      200: z.object({
        items: z.array(productListItemSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listPublicProducts: {
    method: "GET",
    path: "/v1/public/:schoolId/products",
    pathParams: publicSchoolPathParams,
    query: listProductsQuerySchema,
    responses: {
      200: z.object({
        items: z.array(publicProductListItemSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getCaptchaConfig: {
    method: "GET",
    path: "/v1/public/captcha",
    responses: {
      200: z.object({
        provider: z.literal("turnstile").nullable(),
        siteKey: z.string().nullable(),
      }),
    },
    summary:
      "Site key for the captcha that public forms send in the x-captcha-response header; null when captcha is off",
  },
  getDashboardSignInMethods: {
    method: "GET",
    path: "/v1/public/dashboard-sign-in-methods",
    responses: {
      200: z.object({ methods: z.array(z.enum(["email", "google"])) }),
    },
    summary: "How school owners and team members can sign in to the dashboard",
  },
  resolvePublicHost: {
    method: "GET",
    path: "/v1/public/resolve-host",
    query: z.object({ host: z.string().trim().min(1).max(253) }),
    responses: {
      200: z.object({
        schoolId: z.string(),
        subdomain: z.string(),
        name: z.string(),
        /** The site is not available: pending checkout, imported or suspended. */
        offline: z.boolean(),
        /** The origin of the school's custom domain, when this host is only
         * its second address; null on the school's main address. */
        canonicalOrigin: z.string().nullable(),
        /** Send visitors to `canonicalOrigin` instead of serving the site. */
        redirect: z.boolean(),
      }),
      404: platformErrorSchema,
    },
    summary:
      "Resolve a school website host (verified custom domain or platform subdomain) to its school",
  },
  createCheckoutSession: {
    method: "POST",
    path: "/v1/public/:schoolId/checkout-sessions",
    pathParams: publicSchoolPathParams,
    body: createCheckoutSessionBodySchema,
    responses: {
      201: storefrontCheckoutSessionSchema,
      400: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCheckoutSession: {
    method: "GET",
    path: "/v1/public/:schoolId/checkout-sessions/:sessionId",
    pathParams: publicSchoolPathParams.extend({ sessionId: z.string() }),
    responses: {
      200: storefrontCheckoutSessionSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  applyCheckoutSessionCoupon: {
    method: "POST",
    path: "/v1/public/:schoolId/checkout-sessions/:sessionId/coupon",
    pathParams: publicSchoolPathParams.extend({ sessionId: z.string() }),
    body: applyCheckoutCouponBodySchema,
    responses: {
      200: storefrontCheckoutSessionSchema,
      400: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      429: platformErrorSchema,
    },
    summary: "Apply a discount code to a checkout session and return the new price",
  },
  removeCheckoutSessionCoupon: {
    method: "DELETE",
    path: "/v1/public/:schoolId/checkout-sessions/:sessionId/coupon",
    pathParams: publicSchoolPathParams.extend({ sessionId: z.string() }),
    responses: {
      200: storefrontCheckoutSessionSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
    summary: "Remove the discount code from a checkout session",
  },
  setCheckoutSessionOrderBump: {
    method: "POST",
    path: "/v1/public/:schoolId/checkout-sessions/:sessionId/order-bump",
    pathParams: publicSchoolPathParams.extend({ sessionId: z.string() }),
    body: z.object({}).strict(),
    responses: {
      200: storefrontCheckoutSessionSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      429: platformErrorSchema,
    },
    summary: "Add the offered extra product to a checkout session and return the new price",
  },
  removeCheckoutSessionOrderBump: {
    method: "DELETE",
    path: "/v1/public/:schoolId/checkout-sessions/:sessionId/order-bump",
    pathParams: publicSchoolPathParams.extend({ sessionId: z.string() }),
    responses: {
      200: storefrontCheckoutSessionSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
    summary: "Take the offered extra product off a checkout session",
  },
  listPublicCommunities: {
    method: "GET",
    path: "/v1/public/:schoolId/communities",
    pathParams: publicSchoolPathParams,
    query: communityListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(publicCommunityListItemSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listPublicEvents: {
    method: "GET",
    path: "/v1/public/:schoolId/events",
    pathParams: publicSchoolPathParams,
    query: publicEventListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(learnerEventSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicEvent: {
    method: "GET",
    path: "/v1/public/:schoolId/events/:eventId",
    pathParams: publicSchoolPathParams.extend({ eventId: z.string() }),
    responses: {
      200: learnerEventSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicEventCalendar: {
    method: "GET",
    path: "/v1/public/:schoolId/events/:eventId/calendar",
    pathParams: publicSchoolPathParams.extend({ eventId: z.string() }),
    responses: {
      200: eventCalendarFileSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicCommunity: {
    method: "GET",
    path: "/v1/public/:schoolId/communities/:communityId",
    pathParams: publicSchoolPathParams.extend({ communityId: z.string() }),
    responses: {
      200: communitySchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listPublicCommunityPlans: {
    method: "GET",
    path: "/v1/public/:schoolId/communities/:communityId/plans",
    pathParams: publicSchoolPathParams.extend({ communityId: z.string() }),
    responses: {
      200: z.object({ items: z.array(publicCommunityPaymentPlanSchema) }),
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicSiteSettings: {
    method: "GET",
    path: "/v1/public/:schoolId/site/settings",
    pathParams: publicSchoolPathParams,
    responses: {
      200: publicSiteSettingsSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getPublicSitePage: {
    method: "GET",
    path: "/v1/public/:schoolId/site/pages",
    pathParams: publicSchoolPathParams,
    query: z.object({ slug: z.string().max(200).default("") }),
    responses: {
      200: publicSitePageSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getPublicSiteSitemap: {
    method: "GET",
    path: "/v1/public/:schoolId/site/sitemap",
    pathParams: publicSchoolPathParams,
    responses: {
      200: publicSiteSitemapSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listPublicSiteBlogs: {
    method: "GET",
    path: "/v1/public/:schoolId/site/blogs",
    pathParams: publicSchoolPathParams,
    responses: {
      200: z.object({ items: z.array(publicSiteBlogSchema), total: z.number().int() }),
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getPublicSiteBlog: {
    method: "GET",
    path: "/v1/public/:schoolId/site/blogs/:slug",
    pathParams: publicSchoolPathParams.extend({ slug: z.string().min(1).max(200) }),
    responses: {
      200: publicSiteBlogSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listContacts: {
    method: "GET",
    path: "/v1/contacts",
    query: listContactsQuerySchema,
    responses: {
      200: z.object({
        items: z.array(contactSchema),
        total: z.number().int().nonnegative(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  createContact: {
    method: "POST",
    path: "/v1/contacts",
    body: createContactBodySchema,
    responses: {
      200: contactSchema,
      201: contactSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  importContacts: {
    method: "POST",
    path: "/v1/contacts/import",
    body: importContactsBodySchema,
    responses: {
      200: importContactsResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getContact: {
    method: "GET",
    path: "/v1/contacts/:contactId",
    pathParams: z.object({ contactId: z.string() }),
    responses: {
      200: contactSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateContact: {
    method: "PATCH",
    path: "/v1/contacts/:contactId",
    pathParams: z.object({ contactId: z.string() }),
    body: updateContactBodySchema,
    responses: {
      200: contactSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateContactMarketing: {
    method: "PATCH",
    path: "/v1/contacts/:contactId/marketing",
    pathParams: z.object({ contactId: z.string() }),
    body: updateContactMarketingBodySchema,
    responses: {
      200: contactMarketingSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  deleteContact: {
    method: "DELETE",
    path: "/v1/contacts/:contactId",
    pathParams: z.object({ contactId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: z.object({ success: z.literal(true) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listContactConsent: {
    method: "GET",
    path: "/v1/contacts/:contactId/consent",
    pathParams: z.object({ contactId: z.string() }),
    responses: {
      200: contactConsentHistorySchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listContactCookieConsents: {
    method: "GET",
    path: "/v1/contacts/:contactId/cookie-consents",
    pathParams: z.object({ contactId: z.string() }),
    responses: {
      200: z.object({ items: z.array(contactCookieConsentSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  exportContactData: {
    method: "POST",
    path: "/v1/contacts/:contactId/data-export",
    pathParams: z.object({ contactId: z.string() }),
    body: exportContactDataBodySchema,
    responses: {
      200: exportContactDataResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  filterPreviewContacts: {
    method: "POST",
    path: "/v1/contacts/filter-preview",
    body: filterPreviewBodySchema,
    responses: {
      200: z.object({
        filter: contactFilterSetSchema,
        totalCount: z.number().int().nonnegative(),
        contacts: z.array(contactSchema),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listContactSegments: {
    method: "GET",
    path: "/v1/contact-segments",
    responses: {
      200: z.object({
        items: z.array(contactSegmentSchema),
        unsupportedCount: z.number().int().nonnegative(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  createContactSegment: {
    method: "POST",
    path: "/v1/contact-segments",
    body: createContactSegmentBodySchema,
    responses: {
      201: contactSegmentSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getContactSegment: {
    method: "GET",
    path: "/v1/contact-segments/:segmentId",
    pathParams: z.object({ segmentId: z.string() }),
    responses: {
      200: contactSegmentSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      422: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateContactSegment: {
    method: "PATCH",
    path: "/v1/contact-segments/:segmentId",
    pathParams: z.object({ segmentId: z.string() }),
    body: updateContactSegmentBodySchema,
    responses: {
      200: contactSegmentSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      422: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  deleteContactSegment: {
    method: "DELETE",
    path: "/v1/contact-segments/:segmentId",
    pathParams: z.object({ segmentId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: z.object({ success: z.literal(true) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listContactTags: {
    method: "GET",
    path: "/v1/contact-tags",
    responses: {
      200: z.object({ items: z.array(contactTagSummarySchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getContactTagReferences: {
    method: "GET",
    path: "/v1/contact-tags/:tag/references",
    pathParams: z.object({ tag: z.string() }),
    responses: {
      200: contactTagReferencesSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  renameContactTag: {
    method: "PATCH",
    path: "/v1/contact-tags/:tag",
    pathParams: z.object({ tag: z.string() }),
    body: renameContactTagBodySchema,
    responses: {
      200: renameContactTagResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  deleteContactTag: {
    method: "DELETE",
    path: "/v1/contact-tags/:tag",
    pathParams: z.object({ tag: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: deleteContactTagResultSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getContactSegmentMembers: {
    method: "GET",
    path: "/v1/contact-segments/:segmentId/members",
    pathParams: z.object({ segmentId: z.string() }),
    query: z.object({
      page: z.coerce.number().int().min(1).default(1),
      rowsPerPage: z.coerce.number().int().min(1).max(100).default(20),
    }),
    responses: {
      200: z.object({
        segment: contactSegmentSchema,
        totalCount: z.number().int().nonnegative(),
        contacts: z.array(contactSchema),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      422: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  subscribeNewsletter: {
    method: "POST",
    path: "/v1/public/:schoolId/newsletter/subscribe",
    pathParams: publicSchoolPathParams,
    body: newsletterSubscribeBodySchema,
    responses: {
      200: z.object({
        /** `confirmation_sent` when the school uses double opt-in: the
         * person is subscribed once they click the emailed link. */
        status: z.enum(["subscribed", "confirmation_sent"]),
        email: z.string(),
      }),
      400: platformErrorSchema,
      409: platformErrorSchema,
      429: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  /**
   * Turns off the learner notification email a signed link is about. It is
   * the `List-Unsubscribe` one-click target (RFC 8058): mailbox providers
   * POST `List-Unsubscribe=One-Click` as a form, which is ignored, and the
   * school site's unsubscribe page posts here too. Needs no sign-in.
   */
  unsubscribeNotificationEmails: {
    method: "POST",
    path: "/v1/public/:schoolId/notification-emails/unsubscribe/:token",
    pathParams: notificationEmailTokenPathParams,
    body: c.noBody(),
    responses: {
      200: notificationEmailUnsubscribeSchema,
      400: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  /** Undoes `unsubscribeNotificationEmails` from the same link. */
  resubscribeNotificationEmails: {
    method: "POST",
    path: "/v1/public/:schoolId/notification-emails/resubscribe/:token",
    pathParams: notificationEmailTokenPathParams,
    body: notificationEmailResubscribeBodySchema,
    responses: {
      200: z.object({ status: z.literal("resubscribed"), types: z.array(z.string()) }),
      400: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  /** The button on the page a double opt-in confirmation link opens. */
  confirmNewsletterSubscription: {
    method: "POST",
    path: "/v1/public/:schoolId/newsletter/confirm",
    pathParams: publicSchoolPathParams,
    body: newsletterConfirmBodySchema,
    responses: {
      200: z.object({ status: z.literal("confirmed") }),
      400: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  createProduct: {
    method: "POST",
    path: "/v1/products",
    body: createProductBodySchema,
    responses: {
      201: productSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  updateProduct: {
    method: "PATCH",
    path: "/v1/products/:productId",
    pathParams: z.object({ productId: z.string() }),
    body: updateProductBodySchema,
    responses: {
      200: productSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getProductCertificateTemplate: {
    method: "GET",
    path: "/v1/products/:productId/certificate-template",
    pathParams: z.object({ productId: z.string() }),
    responses: {
      200: productCertificateTemplateSchema.nullable(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  upsertProductCertificateTemplate: {
    method: "PUT",
    path: "/v1/products/:productId/certificate-template",
    pathParams: z.object({ productId: z.string() }),
    body: upsertProductCertificateTemplateBodySchema,
    responses: {
      200: productCertificateTemplateSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteProduct: {
    method: "DELETE",
    path: "/v1/products/:productId",
    pathParams: z.object({ productId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listPlans: {
    method: "GET",
    path: "/v1/products/:productId/plans",
    pathParams: z.object({ productId: z.string() }),
    responses: {
      200: z.object({ items: z.array(storefrontPlanSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listPublicPlans: {
    method: "GET",
    path: "/v1/public/:schoolId/products/:productId/plans",
    pathParams: publicSchoolPathParams.extend({ productId: z.string() }),
    responses: {
      200: z.object({ items: z.array(storefrontPlanSchema) }),
      400: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createPlan: {
    method: "POST",
    path: "/v1/products/:productId/plans",
    pathParams: z.object({ productId: z.string() }),
    body: createStorefrontPlanBodySchema,
    responses: {
      201: storefrontPlanSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  updatePlan: {
    method: "PATCH",
    path: "/v1/plans/:planId",
    pathParams: z.object({ planId: z.string() }),
    body: updateStorefrontPlanBodySchema,
    responses: {
      200: storefrontPlanSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  setDefaultPlan: {
    method: "POST",
    path: "/v1/plans/:planId/default",
    pathParams: z.object({ planId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: storefrontPlanSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  setPlanOrderBump: {
    method: "PUT",
    path: "/v1/plans/:planId/order-bump",
    pathParams: z.object({ planId: z.string() }),
    body: setPlanOrderBumpBodySchema,
    responses: {
      200: planOrderBumpSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
    summary: "Offer an add-on at checkout for a product plan",
  },
  removePlanOrderBump: {
    method: "DELETE",
    path: "/v1/plans/:planId/order-bump",
    pathParams: z.object({ planId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
    summary: "Stop offering an add-on at checkout for a product plan",
  },
  archivePlan: {
    method: "POST",
    path: "/v1/plans/:planId/archive",
    pathParams: z.object({ planId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: storefrontPlanSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listCoupons: {
    method: "GET",
    path: "/v1/coupons",
    responses: {
      200: z.object({ items: z.array(couponSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
    summary: "List the school's discount codes with their redemptions and revenue",
  },
  createCoupon: {
    method: "POST",
    path: "/v1/coupons",
    body: createCouponBodySchema,
    responses: {
      201: couponSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
    summary: "Create a discount code",
  },
  getCoupon: {
    method: "GET",
    path: "/v1/coupons/:couponId",
    pathParams: z.object({ couponId: z.string() }),
    responses: {
      200: couponSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
    summary: "Get a discount code with its redemptions and revenue",
  },
  updateCoupon: {
    method: "PATCH",
    path: "/v1/coupons/:couponId",
    pathParams: z.object({ couponId: z.string() }),
    body: updateCouponBodySchema,
    responses: {
      200: couponSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
    summary: "Change a discount code",
  },
  deleteCoupon: {
    method: "DELETE",
    path: "/v1/coupons/:couponId",
    pathParams: z.object({ couponId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
    summary: "Delete a discount code",
  },
  listCommunityPlans: {
    method: "GET",
    path: "/v1/communities/:communityId/plans",
    pathParams: z.object({ communityId: z.string() }),
    responses: {
      200: z.object({ items: z.array(communityPaymentPlanSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createCommunityPlan: {
    method: "POST",
    path: "/v1/communities/:communityId/plans",
    pathParams: z.object({ communityId: z.string() }),
    body: createCommunityPaymentPlanBodySchema,
    responses: {
      201: communityPaymentPlanSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  updateCommunityPlan: {
    method: "PATCH",
    path: "/v1/community-plans/:planId",
    pathParams: z.object({ planId: z.string() }),
    body: updateCommunityPaymentPlanBodySchema,
    responses: {
      200: communityPaymentPlanSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  setDefaultCommunityPlan: {
    method: "POST",
    path: "/v1/community-plans/:planId/default",
    pathParams: z.object({ planId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: communityPaymentPlanSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  archiveCommunityPlan: {
    method: "POST",
    path: "/v1/community-plans/:planId/archive",
    pathParams: z.object({ planId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: communityPaymentPlanSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  setCommunityPlanOrderBump: {
    method: "PUT",
    path: "/v1/community-plans/:planId/order-bump",
    pathParams: z.object({ planId: z.string() }),
    body: setPlanOrderBumpBodySchema,
    responses: {
      200: planOrderBumpSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
    summary: "Offer an add-on at checkout for a community plan",
  },
  removeCommunityPlanOrderBump: {
    method: "DELETE",
    path: "/v1/community-plans/:planId/order-bump",
    pathParams: z.object({ planId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
    summary: "Stop offering an add-on at checkout for a community plan",
  },
  getProduct: {
    method: "GET",
    path: "/v1/products/:productId",
    pathParams: z.object({ productId: z.string() }),
    responses: {
      200: productDetailSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicProduct: {
    method: "GET",
    path: "/v1/public/:schoolId/products/:productId",
    pathParams: publicSchoolPathParams.extend({ productId: z.string() }),
    responses: {
      200: learnerProductDetailSchema,
      404: platformErrorSchema,
    },
    summary:
      "Read a published product; a learner session for the same school receives its enrolled view",
  },
  getPublicLoginMethods: {
    method: "GET",
    path: "/v1/public/:schoolId/login-methods",
    pathParams: publicSchoolPathParams,
    responses: {
      200: z.object({
        schoolId: z.string(),
        loginMethods: z.array(z.enum(["email", "google", "sso"])),
        hasGoogle: z.boolean(),
        hasSso: z.boolean(),
        ssoDisplayName: z.string().nullable(),
      }),
      404: platformErrorSchema,
    },
  },
  signUpForLeadMagnet: {
    method: "POST",
    path: "/v1/public/:schoolId/lead-magnets",
    pathParams: publicSchoolPathParams,
    body: leadMagnetSignUpBodySchema,
    responses: {
      200: z.object({ status: z.literal("sent"), email: z.string() }),
      400: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      422: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getProductAnalytics: {
    method: "GET",
    path: "/v1/products/:productId/analytics",
    pathParams: z.object({ productId: z.string() }),
    query: z.object({ range: productAnalyticsRangeSchema.default("7d") }),
    responses: {
      200: productAnalyticsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listProductCustomers: {
    method: "GET",
    path: "/v1/products/:productId/customers",
    pathParams: z.object({ productId: z.string() }),
    query: listProductCustomersQuerySchema,
    responses: {
      200: z.object({
        items: z.array(productCustomerSchema),
        total: z.number().int().nonnegative(),
        page: z.number().int().positive(),
        limit: z.number().int().positive(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getProductCustomerProgress: {
    method: "GET",
    path: "/v1/products/:productId/customers/:customerId/progress",
    pathParams: z.object({ productId: z.string(), customerId: z.string() }),
    responses: {
      200: productCustomerProgressSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  cancelProductCustomerSubscription: {
    method: "POST",
    path: "/v1/products/:productId/customers/:customerId/subscription/cancel",
    pathParams: z.object({ productId: z.string(), customerId: z.string() }),
    body: z.object({}).default({}),
    summary:
      "Stop renewing a customer's subscription for a product. Access continues until the paid period ends.",
    responses: {
      200: productSubscriptionSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  removeProductCustomerAccess: {
    method: "POST",
    path: "/v1/products/:productId/customers/:customerId/remove-access",
    pathParams: z.object({ productId: z.string(), customerId: z.string() }),
    body: z.object({}).default({}),
    summary:
      "Remove a customer's access to a product now, cancelling any subscription immediately.",
    responses: {
      200: productCustomerAccessRemovedSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getSchoolOverview: {
    method: "GET",
    path: "/v1/school/overview",
    query: z.object({ range: activityRangeSchema.default("7d") }),
    responses: {
      200: schoolOverviewSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createPreviewGrant: {
    method: "POST",
    path: "/v1/products/:productId/preview",
    pathParams: z.object({ productId: z.string() }),
    body: createPreviewGrantBodySchema,
    responses: {
      201: previewGrantSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  readPreviewProduct: {
    method: "GET",
    path: "/v1/preview/products/:productId",
    pathParams: z.object({ productId: z.string() }),
    headers: z.object({ "x-preview-token": z.string().min(1) }),
    responses: {
      200: learnerProductDetailSchema,
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicLessonMedia: {
    method: "GET",
    path: "/v1/public/:schoolId/products/:productId/lessons/:lessonId/media",
    pathParams: publicSchoolPathParams.extend({
      productId: z.string(),
      lessonId: z.string(),
    }),
    /** `stored`: answer from our own records, without making fresh links. */
    query: z.object({ stored: z.enum(["true", "false"]).optional() }),
    responses: {
      200: learnerLessonMediaSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPreviewLessonMedia: {
    method: "GET",
    path: "/v1/preview/products/:productId/lessons/:lessonId/media",
    pathParams: z.object({ productId: z.string(), lessonId: z.string() }),
    headers: z.object({ "x-preview-token": z.string().min(1) }),
    responses: {
      200: learnerLessonMediaSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPublicLessonMediaItem: {
    method: "GET",
    path: "/v1/public/:schoolId/products/:productId/lessons/:lessonId/media/:mediaId",
    pathParams: publicSchoolPathParams.extend({
      productId: z.string(),
      lessonId: z.string(),
      mediaId: z.string(),
    }),
    summary: "Read one media item a lesson uses, under the lesson's own access rules",
    responses: {
      200: learnerLessonMediaSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getPreviewLessonMediaItem: {
    method: "GET",
    path: "/v1/preview/products/:productId/lessons/:lessonId/media/:mediaId",
    pathParams: z.object({
      productId: z.string(),
      lessonId: z.string(),
      mediaId: z.string(),
    }),
    headers: z.object({ "x-preview-token": z.string().min(1) }),
    summary: "Read one media item a lesson uses, with a product preview grant",
    responses: {
      200: learnerLessonMediaSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerScormRuntime: {
    method: "GET",
    path: "/v1/learner/products/:productId/lessons/:lessonId/scorm/runtime",
    pathParams: z.object({ productId: z.string(), lessonId: z.string() }),
    responses: {
      200: scormRuntimeStateSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateLearnerScormRuntime: {
    method: "POST",
    path: "/v1/learner/products/:productId/lessons/:lessonId/scorm/runtime",
    pathParams: z.object({ productId: z.string(), lessonId: z.string() }),
    body: scormRuntimeUpdateBodySchema,
    responses: {
      200: scormRuntimeStateSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  processScormPackage: {
    method: "POST",
    path: "/v1/lessons/:lessonId/scorm/process",
    pathParams: z.object({ lessonId: z.string() }),
    body: processScormPackageBodySchema,
    responses: {
      200: z.object({
        success: z.literal(true),
        packageInfo: scormPackageInfoSchema,
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLearnerQuizAttempt: {
    method: "GET",
    path: "/v1/learner/products/:productId/lessons/:lessonId/evaluation",
    pathParams: z.object({ productId: z.string(), lessonId: z.string() }),
    summary:
      "Read the signed-in learner's latest attempt at the lesson's current quiz, or null",
    responses: {
      200: quizAttemptSchema.nullable(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  evaluateLearnerQuiz: {
    method: "POST",
    path: "/v1/learner/products/:productId/lessons/:lessonId/evaluation",
    pathParams: z.object({ productId: z.string(), lessonId: z.string() }),
    body: evaluateQuizBodySchema,
    responses: {
      200: quizEvaluationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  createLesson: {
    method: "POST",
    path: "/v1/products/:productId/lessons",
    pathParams: z.object({ productId: z.string() }),
    body: createLessonBodySchema,
    responses: {
      201: lessonSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listSections: {
    method: "GET",
    path: "/v1/products/:productId/sections",
    pathParams: z.object({ productId: z.string() }),
    responses: {
      200: z.object({ items: z.array(sectionSchema) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createSection: {
    method: "POST",
    path: "/v1/products/:productId/sections",
    pathParams: z.object({ productId: z.string() }),
    body: createSectionBodySchema,
    responses: {
      201: sectionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  reorderSections: {
    method: "POST",
    path: "/v1/products/:productId/sections/reorder",
    pathParams: z.object({ productId: z.string() }),
    body: reorderSectionsBodySchema,
    responses: {
      200: z.object({ items: z.array(sectionSchema) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  reorderLessons: {
    method: "POST",
    path: "/v1/products/:productId/lessons/reorder",
    pathParams: z.object({ productId: z.string() }),
    body: reorderLessonsBodySchema,
    responses: {
      200: z.object({ items: z.array(lessonSummarySchema) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getLessonContentFormat: {
    method: "GET",
    path: "/v1/lesson-content-format",
    summary:
      "Describe the Markdown a lesson page may hold, including blocks this school may not add now",
    responses: {
      200: lessonContentFormatSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getLesson: {
    method: "GET",
    path: "/v1/lessons/:lessonId",
    pathParams: z.object({ lessonId: z.string() }),
    summary: "Read one lesson with its page content as JSON and Markdown",
    responses: {
      200: lessonSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateLesson: {
    method: "PATCH",
    path: "/v1/lessons/:lessonId",
    pathParams: z.object({ lessonId: z.string() }),
    body: updateLessonBodySchema,
    responses: {
      200: lessonSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  publishLessonContent: {
    method: "POST",
    path: "/v1/lessons/:lessonId/publish-content",
    pathParams: z.object({ lessonId: z.string() }),
    body: lessonDraftActionBodySchema,
    summary:
      "Publish a lesson page's draft content so learners see it; an incomplete quiz is refused",
    responses: {
      200: lessonSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  discardLessonDraft: {
    method: "POST",
    path: "/v1/lessons/:lessonId/discard-draft",
    pathParams: z.object({ lessonId: z.string() }),
    body: lessonDraftActionBodySchema,
    summary:
      "Throw away a lesson page's unpublished content and go back to the published version",
    responses: {
      200: lessonSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  deleteLesson: {
    method: "DELETE",
    path: "/v1/lessons/:lessonId",
    pathParams: z.object({ lessonId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateSection: {
    method: "PATCH",
    path: "/v1/sections/:sectionId",
    pathParams: z.object({ sectionId: z.string() }),
    body: updateSectionBodySchema,
    responses: {
      200: sectionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteSection: {
    method: "DELETE",
    path: "/v1/sections/:sectionId",
    pathParams: z.object({ sectionId: z.string() }),
    responses: {
      200: z.object({ id: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  authorizeMediaUpload: {
    method: "POST",
    path: "/v1/media/upload-authorizations",
    body: authorizeMediaUploadBodySchema,
    responses: {
      201: staffMediaUploadAuthorizationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  finalizeMediaUpload: {
    method: "POST",
    path: "/v1/media",
    body: finalizeMediaUploadBodySchema,
    responses: {
      201: mediaSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listMedia: {
    method: "GET",
    path: "/v1/media",
    query: z.object({
      search: z.string().max(200).optional(),
      cursor: z.string().max(500).optional(),
      limit: z.coerce.number().int().min(1).max(50).default(25),
      category: mediaCategorySchema.default("library"),
      // Pickers for places anyone can see (featured images, branding) list
      // only public files, because private ones are served by expiring URLs.
      accessPolicy: mediaAccessPolicySchema.optional(),
    }),
    responses: {
      200: z.object({ items: z.array(mediaSchema), nextCursor: z.string().nullable() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  searchUnsplash: {
    method: "GET",
    path: "/v1/media/unsplash",
    query: searchUnsplashQuerySchema,
    responses: {
      200: searchUnsplashResponseSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      502: platformErrorSchema,
    },
  },
  getMedia: {
    method: "GET",
    path: "/v1/media/:mediaId",
    pathParams: z.object({ mediaId: z.string() }),
    responses: {
      200: mediaSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateMedia: {
    method: "PATCH",
    path: "/v1/media/:mediaId",
    pathParams: z.object({ mediaId: z.string() }),
    body: updateMediaBodySchema,
    responses: {
      200: mediaSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteMedia: {
    method: "DELETE",
    path: "/v1/media/:mediaId",
    pathParams: z.object({ mediaId: z.string() }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listMediaReferences: {
    method: "GET",
    path: "/v1/media/:mediaId/references",
    pathParams: z.object({ mediaId: z.string() }),
    responses: {
      200: z.object({ items: z.array(mediaReferenceSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  grantLearnerMembership: {
    method: "POST",
    path: "/v1/memberships",
    body: z.object({
      productId: z.string().min(1),
      email: z.string().email(),
      name: z.string().min(1).max(200).default("Learner"),
    }),
    responses: {
      201: learnerMembershipSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  learnerRequestEmailCode: {
    method: "POST",
    path: "/v1/learner/auth/email-code",
    summary: "Email a learner a sign-in code for this school",
    body: learnerEmailCodeBodySchema,
    responses: {
      204: z.undefined(),
      400: platformErrorSchema,
      404: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  learnerVerifyEmailCode: {
    method: "POST",
    path: "/v1/learner/auth/email-code/verify",
    summary: "Sign a learner in to this school with an emailed code",
    body: learnerVerifyEmailCodeBodySchema,
    responses: {
      200: learnerSignInSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  learnerStartGoogleSignIn: {
    method: "POST",
    path: "/v1/learner/auth/google",
    summary: "Start Google sign-in for a school website",
    body: learnerStartGoogleBodySchema,
    responses: {
      200: z.object({ url: z.string().url() }),
      400: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  learnerStartSsoSignIn: {
    method: "POST",
    path: "/v1/learner/auth/sso",
    summary: "Start single sign-on for a school website",
    body: learnerStartSsoBodySchema,
    responses: {
      200: z.object({ url: z.string().url() }),
      400: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  consumeSchoolAuthTicket: {
    method: "POST",
    path: "/v1/auth/tickets/consume",
    summary: "Swap a sign-in ticket for a school session",
    body: consumeSchoolAuthTicketBodySchema,
    responses: {
      200: learnerSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
    },
  },
  learnerSignOut: {
    method: "POST",
    path: "/v1/learner/auth/sign-out",
    body: z.object({}).default({}),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
    },
  },
  learnerMe: {
    method: "GET",
    path: "/v1/learner/me",
    responses: {
      200: learnerSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getLearnerSiteCodeInjection: {
    method: "GET",
    path: "/v1/learner/site/code-injection",
    responses: {
      200: learnerSiteCodeInjectionSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
    summary:
      "The school's injected code for its owner while the plan keeps it private (a trial); refused for anyone else",
  },
  recordLearnerCookieConsent: {
    method: "POST",
    path: "/v1/learner/site/cookie-consent",
    body: recordCookieConsentBodySchema,
    responses: {
      204: z.undefined(),
      400: platformErrorSchema,
      404: platformErrorSchema,
      429: platformErrorSchema,
    },
    summary:
      "Record a visitor's cookie consent decision in the school's consent log; signed-in learners are attached to it",
  },
  linkLearnerCookieConsent: {
    method: "POST",
    path: "/v1/learner/site/cookie-consent/link",
    body: linkCookieConsentBodySchema,
    responses: {
      200: z.object({ linked: z.number().int() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
    summary:
      "Attach the signed-in learner to the school's unlinked consent log entries made with their consent cookie",
  },
  updateLearnerProfile: {
    method: "PATCH",
    path: "/v1/learner/me",
    body: updateLearnerProfileBodySchema,
    responses: {
      200: learnerSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  exportLearnerData: {
    method: "POST",
    path: "/v1/learner/me/data-export",
    summary: "Download everything the school holds about the signed-in learner",
    body: exportContactDataBodySchema,
    responses: {
      200: exportContactDataResultSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  requestLearnerAccountDeletion: {
    method: "POST",
    path: "/v1/learner/me/deletion-request",
    summary: "Ask the school to delete the signed-in learner's account",
    body: z.object({}).default({}),
    responses: {
      200: learnerAccountDeletionRequestSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  cancelLearnerAccountDeletionRequest: {
    method: "DELETE",
    path: "/v1/learner/me/deletion-request",
    summary: "Withdraw the signed-in learner's request to delete their account",
    body: z.object({}).default({}),
    responses: {
      200: learnerAccountDeletionRequestSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createLearnerMembership: {
    method: "POST",
    path: "/v1/learner/memberships",
    body: createLearnerMembershipBodySchema,
    responses: {
      201: learnerMembershipSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  learnerCreateDownloadLink: {
    method: "POST",
    path: "/v1/learner/products/:productId/download",
    pathParams: z.object({ productId: z.string() }),
    body: createLearnerDownloadLinkBodySchema,
    responses: {
      201: learnerDownloadLinkSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  learnerCheckout: {
    method: "POST",
    path: "/v1/learner/checkout",
    body: createLearnerCheckoutBodySchema,
    responses: {
      200: storefrontCheckoutSchema,
      201: storefrontCheckoutSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  startLearnerCheckoutSession: {
    method: "POST",
    path: "/v1/learner/checkout-sessions/:sessionId/checkout",
    pathParams: z.object({ sessionId: z.string() }),
    body: startCheckoutSessionBodySchema,
    responses: {
      200: checkoutSessionStartResponseSchema,
      201: checkoutSessionStartResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getLearnerCheckout: {
    method: "GET",
    path: "/v1/learner/checkouts/:checkoutId",
    pathParams: z.object({ checkoutId: z.string() }),
    responses: {
      200: storefrontCheckoutSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  learnerCompleteLesson: {
    method: "POST",
    path: "/v1/learner/lessons/:lessonId/complete",
    pathParams: z.object({ lessonId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: progressSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  stripeWebhook: {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    body: z.unknown(),
    responses: {
      200: paymentWebhookResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  razorpayWebhook: {
    method: "POST",
    path: "/v1/storefront/webhooks/razorpay",
    body: z.unknown(),
    responses: {
      200: paymentWebhookResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listLearnerProgress: {
    method: "GET",
    path: "/v1/learner/progress",
    query: listLearnerProgressQuerySchema,
    responses: {
      200: z.object({ items: z.array(lessonProgressSchema) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listLearnerPurchases: {
    method: "GET",
    path: "/v1/learner/purchases",
    summary: "List the signed-in learner's purchases and receipts at this school",
    responses: {
      200: z.object({ items: z.array(learnerPurchaseSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listLearnerCertificates: {
    method: "GET",
    path: "/v1/learner/certificates",
    responses: {
      200: z.object({ items: z.array(certificateSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  verifyCertificate: {
    method: "GET",
    path: "/v1/public/:schoolId/certificates/:verificationId",
    pathParams: z.object({ schoolId: z.string(), verificationId: z.string() }),
    responses: {
      200: certificateVerificationSchema,
      404: platformErrorSchema,
    },
  },
  listCertificateTemplates: {
    method: "GET",
    path: "/v1/certificate-templates",
    responses: {
      200: z.object({ items: z.array(certificateTemplateSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createCertificateTemplate: {
    method: "POST",
    path: "/v1/certificate-templates",
    body: createCertificateTemplateBodySchema,
    responses: {
      201: certificateTemplateSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  updateCertificateTemplate: {
    method: "PATCH",
    path: "/v1/certificate-templates/:templateId",
    pathParams: z.object({ templateId: z.string() }),
    body: updateCertificateTemplateBodySchema,
    responses: {
      200: certificateTemplateSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getBillingCatalog: {
    method: "GET",
    path: "/v1/billing/catalog",
    responses: {
      200: billingCatalogSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getEntitlement: {
    method: "GET",
    path: "/v1/billing/entitlement",
    responses: {
      200: entitlementSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listSchools: {
    method: "GET",
    path: "/v1/schools",
    responses: {
      200: z.object({
        items: z.array(schoolSchema),
        /**
         * Whether this account may create a school. False on a self-hosted
         * installation that has its school, or for anyone but its super admin.
         */
        canCreateSchool: z.boolean(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listSchoolTeam: {
    method: "GET",
    path: "/v1/school/team",
    responses: {
      200: z.object({
        members: z.array(schoolTeamMemberSchema),
        invitations: z.array(schoolTeamInvitationSchema),
        viewer: schoolTeamViewerSchema,
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  removeSchoolTeamMember: {
    method: "DELETE",
    path: "/v1/school/team/members/:userId",
    pathParams: z.object({ userId: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  updateSchoolTeamMember: {
    method: "PATCH",
    path: "/v1/school/team/members/:userId",
    pathParams: z.object({ userId: z.string().min(1) }),
    body: z.object({
      permissions: z.array(z.string()),
      presetId: z.string().nullable().optional(),
      expectedVersion: z.number().int().optional(),
    }),
    responses: {
      200: schoolTeamMemberSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  leaveSchoolTeam: {
    method: "POST",
    path: "/v1/school/team/leave",
    body: c.noBody(),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  transferSchoolOwnership: {
    method: "POST",
    path: "/v1/school/team/transfer-ownership",
    body: z.object({
      targetMemberId: z.string().min(1),
    }),
    responses: {
      200: z.object({ ok: z.literal(true) }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  createSchoolTeamInvitation: {
    method: "POST",
    path: "/v1/school/team/invitations",
    body: z.object({
      email: z.string().email(),
      permissions: z.array(z.string()).default([]),
      presetId: z.string().nullable().optional(),
    }),
    responses: {
      201: invitationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  resendSchoolTeamInvitation: {
    method: "POST",
    path: "/v1/school/team/invitations/:invitationId/resend",
    pathParams: z.object({ invitationId: z.string().min(1) }),
    body: c.noBody(),
    responses: {
      200: invitationSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  revokeSchoolTeamInvitation: {
    method: "DELETE",
    path: "/v1/school/team/invitations/:invitationId",
    pathParams: z.object({ invitationId: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getSchoolPaymentSettings: {
    method: "GET",
    path: "/v1/school/payment-settings",
    responses: {
      200: schoolPaymentSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateSchoolPaymentSettings: {
    method: "PATCH",
    path: "/v1/school/payment-settings",
    body: updateSchoolPaymentSettingsBodySchema,
    responses: {
      200: schoolPaymentSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getSchoolPlanFeatures: {
    method: "GET",
    path: "/v1/school/plan-features",
    responses: {
      200: z.object({
        features: z.array(z.string()),
        /** The largest single file staff may upload, in bytes; null for no plan limit. */
        maxUploadBytes: z.number().int().nullable(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
    summary:
      "The features the school's CourseLit plan includes, such as scorm, audit_log and remove_branding, and the largest file it lets staff upload",
  },
  listSchoolAuditEvents: {
    method: "GET",
    path: "/v1/school/audit-events",
    query: auditEventListQuerySchema,
    responses: {
      200: z.object({
        items: z.array(auditEventSchema),
        nextCursor: z.string().nullable(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
    summary: "The school's audit log, newest first (Business plan)",
  },
  getSchoolCodeInjection: {
    method: "GET",
    path: "/v1/school/code-injection",
    responses: {
      200: schoolCodeInjectionSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateSchoolCodeInjection: {
    method: "PATCH",
    path: "/v1/school/code-injection",
    body: updateSchoolCodeInjectionBodySchema,
    responses: {
      200: schoolCodeInjectionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getCookieConsentSettings: {
    method: "GET",
    path: "/v1/school/cookie-consent",
    responses: {
      200: cookieConsentSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateCookieConsentSettings: {
    method: "PATCH",
    path: "/v1/school/cookie-consent",
    body: updateCookieConsentSettingsBodySchema,
    responses: {
      200: cookieConsentSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  // Website / Pages
  listSchoolWebsitePages: {
    method: "GET",
    path: "/v1/school/website/pages",
    responses: {
      200: z.object({ items: z.array(websiteContentSummarySchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  createSchoolWebsitePage: {
    method: "POST",
    path: "/v1/school/website/pages",
    body: createSchoolWebsitePageBodySchema,
    responses: {
      201: websiteContentSummarySchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getSchoolWebsitePage: {
    method: "GET",
    path: "/v1/school/website/pages/:pageId",
    pathParams: z.object({ pageId: z.string().min(1) }),
    responses: {
      200: websitePageSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateSchoolWebsitePage: {
    method: "PATCH",
    path: "/v1/school/website/pages/:pageId",
    pathParams: z.object({ pageId: z.string().min(1) }),
    body: updateSchoolWebsitePageBodySchema,
    responses: {
      200: websitePageSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  deleteSchoolWebsitePage: {
    method: "DELETE",
    path: "/v1/school/website/pages/:pageId",
    pathParams: z.object({ pageId: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  // Website / Branding
  getSchoolWebsiteBranding: {
    method: "GET",
    path: "/v1/school/website/branding",
    responses: {
      200: websiteBrandingSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateSchoolWebsiteBranding: {
    method: "PATCH",
    path: "/v1/school/website/branding",
    body: updateSchoolWebsiteBrandingBodySchema,
    responses: {
      200: websiteBrandingSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  // Website / Branding themes
  listSchoolWebsiteBrandingThemes: {
    method: "GET",
    path: "/v1/school/website/branding/themes",
    responses: {
      200: z.object({ items: z.array(websiteThemeSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  createSchoolWebsiteBrandingTheme: {
    method: "POST",
    path: "/v1/school/website/branding/themes",
    body: createSchoolWebsiteThemeBodySchema,
    responses: {
      201: websiteThemeSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateSchoolWebsiteBrandingTheme: {
    method: "PATCH",
    path: "/v1/school/website/branding/themes/:themeId",
    pathParams: z.object({ themeId: z.string().min(1) }),
    body: updateSchoolWebsiteThemeBodySchema,
    responses: {
      200: websiteThemeSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  // Website / Pages actions
  publishSchoolWebsitePage: {
    method: "POST",
    path: "/v1/school/website/pages/:pageId/publish",
    pathParams: z.object({ pageId: z.string().min(1) }),
    body: websiteDraftActionBodySchema,
    responses: {
      200: websiteContentSummarySchema.extend({
        contentVersion: z.number().int().positive(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  discardSchoolWebsitePage: {
    method: "POST",
    path: "/v1/school/website/pages/:pageId/discard-draft",
    pathParams: z.object({ pageId: z.string().min(1) }),
    body: websiteDraftActionBodySchema,
    responses: {
      200: websitePageSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  // Website / Blogs
  publishSchoolWebsiteBlog: {
    method: "POST",
    path: "/v1/school/website/blogs/:blogId/publish",
    pathParams: z.object({ blogId: z.string().min(1) }),
    body: websiteDraftActionBodySchema,
    responses: {
      200: websiteContentSummarySchema.extend({
        contentVersion: z.number().int().positive(),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  listSchoolWebsiteBlogs: {
    method: "GET",
    path: "/v1/school/website/blogs",
    responses: {
      200: z.object({ items: z.array(websiteContentSummarySchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  createSchoolWebsiteBlog: {
    method: "POST",
    path: "/v1/school/website/blogs",
    body: createSchoolWebsiteBlogBodySchema,
    responses: {
      201: websiteContentSummarySchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  getSchoolWebsiteBlog: {
    method: "GET",
    path: "/v1/school/website/blogs/:blogId",
    pathParams: z.object({ blogId: z.string().min(1) }),
    responses: {
      200: websiteBlogSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateSchoolWebsiteBlog: {
    method: "PATCH",
    path: "/v1/school/website/blogs/:blogId",
    pathParams: z.object({ blogId: z.string().min(1) }),
    body: updateSchoolWebsiteBlogBodySchema,
    responses: {
      200: websiteBlogSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  unpublishSchoolWebsiteBlog: {
    method: "POST",
    path: "/v1/school/website/blogs/:blogId/unpublish",
    pathParams: z.object({ blogId: z.string().min(1) }),
    body: c.noBody(),
    responses: {
      200: websiteBlogSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  discardSchoolWebsiteBlog: {
    method: "POST",
    path: "/v1/school/website/blogs/:blogId/discard-draft",
    pathParams: z.object({ blogId: z.string().min(1) }),
    body: websiteDraftActionBodySchema,
    responses: {
      200: websiteBlogSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  deleteSchoolWebsiteBlog: {
    method: "DELETE",
    path: "/v1/school/website/blogs/:blogId",
    pathParams: z.object({ blogId: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
      500: platformErrorSchema,
    },
  },
  updateSchool: {
    method: "PATCH",
    path: "/v1/schools/:schoolId",
    pathParams: z.object({ schoolId: z.string().min(1) }),
    body: updateSchoolBodySchema,
    responses: {
      200: schoolSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listSchoolHosts: {
    method: "GET",
    path: "/v1/school/hosts",
    responses: {
      200: z.object({
        items: z.array(schoolHostSchema),
        platformDomain: z.string(),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createSchoolHost: {
    method: "POST",
    path: "/v1/school/hosts",
    body: createSchoolHostBodySchema,
    responses: {
      201: createSchoolHostResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  verifySchoolHost: {
    method: "POST",
    path: "/v1/school/hosts/:hostname/verify",
    pathParams: z.object({ hostname: z.string().min(1) }),
    body: verifySchoolHostBodySchema,
    responses: {
      200: schoolHostSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  deleteSchoolHost: {
    method: "DELETE",
    path: "/v1/school/hosts/:hostname",
    pathParams: z.object({ hostname: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listSsoConnections: {
    method: "GET",
    path: "/v1/sso/connections",
    summary: "List the school's single sign-on connections",
    responses: {
      200: z.object({ items: z.array(ssoConnectionSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createSsoConnection: {
    method: "POST",
    path: "/v1/sso/connections",
    summary: "Create a draft single sign-on connection",
    body: createSsoConnectionBodySchema,
    responses: {
      201: ssoConnectionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getSsoConnection: {
    method: "GET",
    path: "/v1/sso/connections/:connectionId",
    pathParams: ssoConnectionPathParams,
    summary: "Read a single sign-on connection",
    responses: {
      200: ssoConnectionSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateSsoConnection: {
    method: "PATCH",
    path: "/v1/sso/connections/:connectionId",
    pathParams: ssoConnectionPathParams,
    summary: "Change a single sign-on connection",
    body: updateSsoConnectionBodySchema,
    responses: {
      200: ssoConnectionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteSsoConnection: {
    method: "DELETE",
    path: "/v1/sso/connections/:connectionId",
    pathParams: ssoConnectionPathParams,
    summary: "Delete a single sign-on connection",
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  addSsoDomain: {
    method: "POST",
    path: "/v1/sso/connections/:connectionId/domains",
    pathParams: ssoConnectionPathParams,
    summary: "Add an email domain to a single sign-on connection",
    body: addSsoDomainBodySchema,
    responses: {
      201: ssoDomainSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  verifySsoDomain: {
    method: "POST",
    path: "/v1/sso/connections/:connectionId/domains/:domain/verify",
    pathParams: ssoConnectionPathParams.extend({ domain: z.string().min(1) }),
    summary: "Check the DNS record that proves the school owns an email domain",
    body: z.object({}).strict(),
    responses: {
      200: ssoDomainSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  deleteSsoDomain: {
    method: "DELETE",
    path: "/v1/sso/connections/:connectionId/domains/:domain",
    pathParams: ssoConnectionPathParams.extend({ domain: z.string().min(1) }),
    summary: "Remove an email domain from a single sign-on connection",
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  startSsoConnectionTest: {
    method: "POST",
    path: "/v1/sso/connections/:connectionId/test",
    pathParams: ssoConnectionPathParams,
    summary: "Start a test sign-in; returns the URL to open",
    body: startSsoConnectionTestBodySchema,
    responses: {
      200: z.object({ url: z.string().url() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getSsoConnectionTestResult: {
    method: "GET",
    path: "/v1/sso/connections/:connectionId/test-results/:requestId",
    pathParams: ssoConnectionPathParams.extend({ requestId: z.string().min(1) }),
    summary: "Read the result of a test sign-in this admin started",
    responses: {
      200: ssoConnectionTestResultSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  activateSsoConnection: {
    method: "POST",
    path: "/v1/sso/connections/:connectionId/activate",
    pathParams: ssoConnectionPathParams,
    summary: "Turn a tested single sign-on connection on",
    body: z.object({}).strict(),
    responses: {
      200: ssoConnectionSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  disableSsoConnection: {
    method: "POST",
    path: "/v1/sso/connections/:connectionId/disable",
    pathParams: ssoConnectionPathParams,
    summary: "Turn a single sign-on connection off and end its sessions",
    body: z.object({}).strict(),
    responses: {
      200: ssoConnectionSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  unlinkSsoIdentity: {
    method: "DELETE",
    path: "/v1/sso/identities/:schoolAccountId",
    pathParams: z.object({ schoolAccountId: z.string().min(1) }),
    summary: "Remove a learner's single sign-on link and end their SSO sessions",
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getSchoolLoginMethods: {
    method: "GET",
    path: "/v1/school/login-methods",
    summary: "Read which sign-in methods the school's learners can use",
    responses: {
      200: schoolLoginMethodsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  updateSchoolLoginMethods: {
    method: "PATCH",
    path: "/v1/school/login-methods",
    summary: "Turn learner sign-in methods on or off",
    body: updateSchoolLoginMethodsBodySchema,
    responses: {
      200: schoolLoginMethodsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createSchool: {
    method: "POST",
    path: "/v1/schools",
    body: createSchoolBodySchema,
    responses: {
      201: createSchoolResponseSchema,
      409: platformErrorSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  checkSchoolSubdomain: {
    method: "GET",
    path: "/v1/schools/subdomain-availability",
    summary: "Check whether a school address is free",
    query: schoolSubdomainAvailabilityQuerySchema,
    responses: {
      200: schoolSubdomainAvailabilitySchema,
      401: platformErrorSchema,
    },
  },
  startSchoolBillingCheckout: {
    method: "POST",
    path: "/v1/school/billing/checkout",
    summary: "Start the CourseLit plan checkout for the school (hosted only)",
    body: startSchoolBillingCheckoutBodySchema,
    responses: {
      200: startSchoolBillingCheckoutResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getSchoolBillingPlan: {
    method: "GET",
    path: "/v1/school/billing",
    summary: "Get the school's CourseLit plan",
    responses: {
      200: schoolBillingPlanSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getSchoolBillingUsage: {
    method: "GET",
    path: "/v1/school/billing/usage",
    summary: "What the school has used against each limit of its CourseLit plan",
    responses: {
      200: z.object({
        items: z.array(
          z.object({
            key: z.enum(["storage_bytes", "marketing_emails_month"]),
            /** Null when it can't be read right now. */
            used: z.number().nullable(),
            /** Null for unlimited. */
            allowed: z.number().nullable(),
            resetsAt: z.string().nullable(),
          }),
        ),
      }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  cancelSchoolBillingPlan: {
    method: "POST",
    path: "/v1/school/billing/cancel",
    summary:
      "Cancel the school's CourseLit plan at the end of the paid period (hosted only)",
    body: z.object({}).strict(),
    responses: {
      200: schoolBillingActionResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  resumeSchoolBillingPlan: {
    method: "POST",
    path: "/v1/school/billing/resume",
    summary:
      "Resume a scheduled cancellation of the school's CourseLit plan (hosted only)",
    body: z.object({}).strict(),
    responses: {
      200: schoolBillingActionResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  getSchoolOnboarding: {
    method: "GET",
    path: "/v1/school/onboarding",
    summary: "Get the school's setup wizard state and onboarding checklist",
    responses: {
      200: schoolOnboardingSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  updateSchoolOnboarding: {
    method: "PATCH",
    path: "/v1/school/onboarding",
    summary: "Save setup wizard progress or change the onboarding checklist",
    body: updateSchoolOnboardingBodySchema,
    responses: {
      200: schoolOnboardingSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getMarketingPreference: {
    method: "GET",
    path: "/v1/marketing-preference",
    summary: "Get whether the signed-in user receives CourseLit's product news",
    responses: {
      200: marketingPreferenceSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  updateMarketingPreference: {
    method: "PUT",
    path: "/v1/marketing-preference",
    summary: "Turn CourseLit's product news on or off for the signed-in user",
    body: updateMarketingPreferenceBodySchema,
    responses: {
      200: marketingPreferenceSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  listAiConnections: {
    method: "GET",
    path: "/v1/ai-connections",
    summary: "List the AI assistants the signed-in user connected over MCP",
    responses: {
      200: listAiConnectionsResponseSchema,
      401: platformErrorSchema,
    },
  },
  disconnectAiConnection: {
    method: "DELETE",
    path: "/v1/ai-connections/:connectionId",
    summary: "Disconnect an AI assistant and revoke its tokens",
    pathParams: z.object({ connectionId: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  selectSchool: {
    method: "POST",
    path: "/api/school/select",
    body: z.object({ schoolId: z.string().min(1) }),
    responses: {
      204: z.undefined(),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listApiKeys: {
    method: "GET",
    path: "/v1/api-keys",
    summary: "List the school's active API keys (school owner, session only)",
    responses: {
      200: listApiKeysResponseSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createApiKey: {
    method: "POST",
    path: "/v1/api-keys",
    summary:
      "Create an API key; the full key is returned only in this response (school owner, session only)",
    body: createApiKeyBodySchema,
    responses: {
      201: createApiKeyResponseSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  revokeApiKey: {
    method: "DELETE",
    path: "/v1/api-keys/:publicId",
    summary: "Revoke an API key immediately (school owner, session only)",
    pathParams: z.object({ publicId: z.string() }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createInvitation: {
    method: "POST",
    path: "/v1/invitations",
    body: z.object({
      email: z.string().email(),
      permissions: z.array(z.string()).default([]),
    }),
    responses: {
      201: invitationSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  previewTeamInvitation: {
    method: "POST",
    path: "/v1/team-invitations/preview",
    body: teamInvitationSecretBodySchema,
    responses: {
      200: teamInvitationPreviewSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  acceptTeamInvitation: {
    method: "POST",
    path: "/v1/team-invitations/accept",
    body: teamInvitationSecretBodySchema,
    responses: {
      200: z.object({ ok: z.literal(true), schoolId: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  rejectTeamInvitation: {
    method: "POST",
    path: "/v1/team-invitations/reject",
    body: teamInvitationSecretBodySchema,
    responses: {
      204: z.undefined(),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  acceptInvitation: {
    method: "POST",
    path: "/v1/invitations/accept",
    body: z.object({ token: z.string().min(1), email: z.string().email() }),
    responses: {
      200: z.object({ ok: z.literal(true), schoolId: z.string() }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  revokeInvitation: {
    method: "DELETE",
    path: "/v1/invitations/:invitationId",
    pathParams: z.object({ invitationId: z.string() }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getSchoolCommunity: {
    method: "GET",
    path: "/v1/community",
    summary: "Get the school's community",
    responses: {
      200: communitySchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listStaffNotificationPreferences: {
    method: "GET",
    path: "/v1/notification-preferences",
    summary: "List the signed-in team member's notification preferences",
    responses: {
      200: z.object({ items: z.array(staffNotificationPreferenceSchema) }),
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  updateStaffNotificationPreference: {
    method: "PATCH",
    path: "/v1/notification-preferences/:type",
    summary: "Update one of the signed-in team member's notification preferences",
    pathParams: z.object({ type: z.string() }),
    body: updateNotificationPreferenceBodySchema,
    responses: {
      200: staffNotificationPreferenceSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getMailingSettings: {
    method: "GET",
    path: "/v1/school/mails/settings",
    summary: "Get the school's mailing settings",
    responses: {
      200: mailingSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getSchoolEmailDelivery: {
    method: "GET",
    path: "/v1/school/mails/delivery",
    summary: "Show whether the school's email goes out through its own mailing team",
    responses: {
      200: schoolEmailDeliverySchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  updateMailingSettings: {
    method: "PATCH",
    path: "/v1/school/mails/settings",
    summary: "Update the school's mailing settings",
    body: updateMailingSettingsBodySchema,
    responses: {
      200: mailingSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getNewsletterSignupSettings: {
    method: "GET",
    path: "/v1/school/mails/newsletter-signup",
    summary: "Get how newsletter signups are subscribed",
    responses: {
      200: newsletterSignupSettingsSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  updateNewsletterSignupSettings: {
    method: "PATCH",
    path: "/v1/school/mails/newsletter-signup",
    summary: "Turn double opt-in for newsletter signups on or off",
    body: updateNewsletterSignupSettingsBodySchema,
    responses: {
      200: newsletterSignupSettingsSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      409: platformErrorSchema,
    },
  },
  listMailSequences: {
    method: "GET",
    path: "/v1/school/mails/sequences",
    summary: "List broadcasts and sequences",
    query: mailSequenceListQuerySchema,
    responses: {
      200: mailServiceListSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createMailSequence: {
    method: "POST",
    path: "/v1/school/mails/sequences",
    summary: "Create a broadcast or sequence",
    body: createMailSequenceBodySchema,
    responses: {
      201: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  getMailSequence: {
    method: "GET",
    path: "/v1/school/mails/sequences/:sequenceId",
    summary: "Get a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string() }),
    responses: {
      200: mailServiceObjectSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateMailSequence: {
    method: "PATCH",
    path: "/v1/school/mails/sequences/:sequenceId",
    summary: "Update a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string() }),
    body: updateMailSequenceBodySchema,
    responses: {
      200: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteMailSequence: {
    method: "DELETE",
    path: "/v1/school/mails/sequences/:sequenceId",
    summary: "Delete a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string() }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getMailSequenceStats: {
    method: "GET",
    path: "/v1/school/mails/sequences/:sequenceId/stats",
    summary: "Get a broadcast or sequence's delivery statistics",
    pathParams: z.object({ sequenceId: z.string() }),
    responses: {
      200: mailServiceObjectSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  listMailSequenceSubscribers: {
    method: "GET",
    path: "/v1/school/mails/sequences/:sequenceId/subscribers",
    summary: "List the contacts who have received a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string() }),
    query: mailSequenceSubscribersQuerySchema,
    responses: {
      200: z.object({
        items: z.array(mailServiceObjectSchema),
        total: z.number().int().nonnegative(),
        page: z.number().int().min(1),
        limit: z.number().int().min(1),
      }),
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  startMailSequence: {
    method: "POST",
    path: "/v1/school/mails/sequences/:sequenceId/start",
    summary: "Start sending a broadcast or sequence (session or OAuth only)",
    pathParams: z.object({ sequenceId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  pauseMailSequence: {
    method: "POST",
    path: "/v1/school/mails/sequences/:sequenceId/pause",
    summary: "Pause a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      200: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  createMailSequenceEmail: {
    method: "POST",
    path: "/v1/school/mails/sequences/:sequenceId/emails",
    summary: "Add an email to a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string() }),
    body: createMailSequenceEmailBodySchema,
    responses: {
      201: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateMailSequenceEmail: {
    method: "PATCH",
    path: "/v1/school/mails/sequences/:sequenceId/emails/:emailId",
    summary: "Update an email of a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string(), emailId: z.string() }),
    body: updateMailSequenceEmailBodySchema,
    responses: {
      200: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteMailSequenceEmail: {
    method: "DELETE",
    path: "/v1/school/mails/sequences/:sequenceId/emails/:emailId",
    summary: "Delete an email from a broadcast or sequence",
    pathParams: z.object({ sequenceId: z.string(), emailId: z.string() }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  sendMailSequenceTestEmail: {
    method: "POST",
    path: "/v1/school/mails/sequences/:sequenceId/emails/:emailId/test",
    summary:
      "Send a test copy of an email to up to five addresses, or to the caller (session or OAuth only)",
    pathParams: z.object({ sequenceId: z.string(), emailId: z.string() }),
    body: sendMailSequenceTestEmailBodySchema,
    responses: {
      200: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
      429: platformErrorSchema,
    },
  },
  listSystemMailTemplates: {
    method: "GET",
    path: "/v1/school/mails/system-templates",
    summary: "List the built-in email templates",
    responses: {
      200: mailTemplateListSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  listMailTemplates: {
    method: "GET",
    path: "/v1/school/mails/templates",
    summary: "List the school's email templates",
    query: mailTemplateListQuerySchema,
    responses: {
      200: mailTemplateListSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  createMailTemplate: {
    method: "POST",
    path: "/v1/school/mails/templates",
    summary: "Create an email template",
    body: mailTemplateBodySchema,
    responses: {
      201: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
    },
  },
  duplicateMailTemplate: {
    method: "POST",
    path: "/v1/school/mails/templates/:templateId/duplicate",
    summary: "Duplicate an email template",
    pathParams: z.object({ templateId: z.string() }),
    body: z.object({}).default({}),
    responses: {
      201: mailServiceObjectSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  getMailTemplate: {
    method: "GET",
    path: "/v1/school/mails/templates/:templateId",
    summary: "Get an email template",
    pathParams: z.object({ templateId: z.string() }),
    responses: {
      200: mailServiceObjectSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  updateMailTemplate: {
    method: "PATCH",
    path: "/v1/school/mails/templates/:templateId",
    summary: "Update an email template",
    pathParams: z.object({ templateId: z.string() }),
    body: mailTemplateBodySchema,
    responses: {
      200: mailServiceObjectSchema,
      400: platformErrorSchema,
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
  deleteMailTemplate: {
    method: "DELETE",
    path: "/v1/school/mails/templates/:templateId",
    summary: "Delete an email template",
    pathParams: z.object({ templateId: z.string() }),
    responses: {
      204: z.undefined(),
      401: platformErrorSchema,
      403: platformErrorSchema,
      404: platformErrorSchema,
    },
  },
});

export type Contract = typeof contract;
export {
  buildMcpParityManifest,
  MCP_HIGH_IMPACT_OPERATIONS,
  MCP_OPEN_WORLD_OPERATIONS,
  type McpParityManifestEntry,
  mcpOperationRisk,
  mcpToolName,
} from "./mcp-parity.js";

export const mcpParityManifest = buildMcpParityManifest(contract);
