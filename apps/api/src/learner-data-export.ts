import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import type {
  ContactDataExport,
  ExportContactDataResult,
} from "@courselit/api-contract";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { ActivityType } from "./activity-types.js";
import {
  createKeyedQueue,
  createTaskLimiter,
  encodeText,
  zipFiles,
} from "./archive-build.js";
import { checkoutItemLinesFor } from "./checkout-add-on.js";
import { getSendLitTeamApiKey } from "./contacts.js";
import { learnerCookieConsents } from "./cookie-consent.js";
import { csvCell, csvLines, toCsv } from "./csv.js";
import { withFreshLinks } from "./media-links.js";
import * as schema from "./db/schema/index.js";
import { assertRateLimit } from "./rate-limit.js";
import {
  getSendLitContact,
  listSendLitContactConsent,
  listSendLitContactDeliveries,
  listSendLitContactEvents,
  type SendLitConfig,
} from "./sendlit-client.js";
import type { AppDb } from "./types.js";

/**
 * One learner's data, for a data access or portability request (GDPR Arts. 15
 * and 20). The collector is school-scoped by construction: every query names
 * the school and the learner's school account, and nothing here reads a row
 * through anyone else's account. Learners download their own data with
 * `exportOwnLearnerData`, which runs the same export for their session's
 * account.
 *
 * What never goes in: session tokens, sign-in code digests, API keys, password
 * hashes, provider credentials and checkout links, and other people's data
 * (their replies, names and emails). Each omission is listed in
 * `LEARNER_DATA_COVERAGE`, which a test keeps in step with the erasure code.
 *
 * Memory: every list is read for one learner only and capped at
 * `MAX_ROWS_PER_SECTION` rows; a list that hits the cap says so in `notices`
 * instead of being cut silently. The zip is built in memory, a batch of rows
 * at a time and compressed off the main thread, and only
 * `MAX_CONCURRENT_EXPORTS` are made at once.
 */

export const LEARNER_DATA_EXPORT_VERSION = 1 as const;
export const MAX_ROWS_PER_SECTION = 50_000;
/** The mailing service rejects a page larger than 50 events with a 400. */
export const EVENTS_PAGE_SIZE = 50;
const MAX_EVENT_PAGES = 20;

type Row = Record<string, unknown>;
type Account = typeof schema.schoolAccounts.$inferSelect;

/** What the mailing service can tell about one contact; absent when it is off. */
export type LearnerMailSource = {
  getContact(): Promise<{
    subscribed: boolean;
    tags: string[];
    customFields: Record<string, unknown>;
    createdAt: string | null;
  }>;
  listDeliveries(): Promise<
    Array<{
      sequenceTitle: string;
      sequenceType: string;
      outcome: string | null;
      createdAt: string | null;
    }>
  >;
  /** The contact's marketing consent history, newest first. */
  listConsent(): Promise<
    Array<{
      action: string;
      channel: string;
      source: string | null;
      wording: string | null;
      actorType: string;
      ipAddress: string | null;
      userAgent: string | null;
      doubleOptIn: boolean | null;
      recordedAt: string;
      consentedAt: string | null;
    }>
  >;
  listEvents(page: number): Promise<{
    items: Array<{
      name: string;
      properties: Record<string, unknown>;
      occurredAt: string;
      source: string;
    }>;
    total?: number;
  }>;
};

/** The mailing service's view of this learner's contact, or null when the school has none. */
export async function sendLitMailSource(
  db: AppDb,
  input: { schoolId: string; account: Pick<Account, "sendlitContactId"> },
  config: SendLitConfig,
): Promise<LearnerMailSource | null> {
  const contactId = input.account.sendlitContactId;
  if (!contactId || !config.server) return null;
  const teamApiKey = await getSendLitTeamApiKey(db, input.schoolId);
  if (!teamApiKey) return null;
  return {
    getContact: async () => {
      const contact = await getSendLitContact(teamApiKey, contactId, { config });
      return {
        subscribed: contact.subscribed,
        tags: contact.tags ?? [],
        customFields: contact.customFields ?? {},
        createdAt: contact.createdAt,
      };
    },
    listDeliveries: () =>
      listSendLitContactDeliveries(teamApiKey, contactId, { config }),
    listConsent: () => listSendLitContactConsent(teamApiKey, contactId, { config }),
    listEvents: (page) =>
      listSendLitContactEvents(
        teamApiKey,
        contactId,
        { page, limit: EVENTS_PAGE_SIZE },
        { config },
      ),
  };
}

const iso = (date: Date | null | undefined): string | null =>
  date ? date.toISOString() : null;

/** Activity details that describe the learner's own action, and nothing else. */
const EXPORTABLE_ACTIVITY_METADATA = [
  "email",
  "source",
  "method",
  "at",
  "emoji",
  "amountMinor",
  "currency",
  "certificateId",
];

type Collector = {
  db: AppDb;
  schoolId: string;
  account: Account;
  notices: ContactDataExport["notices"];
};

/** Rows of one list, with a notice instead of a silent cut when it is too long. */
function capped<T>(collector: Collector, section: string, rows: T[]): T[] {
  if (rows.length <= MAX_ROWS_PER_SECTION) return rows;
  collector.notices.push({
    section,
    message: `Only the first ${MAX_ROWS_PER_SECTION} rows are included; ask the school to export the rest.`,
  });
  return rows.slice(0, MAX_ROWS_PER_SECTION);
}

const LIMIT = MAX_ROWS_PER_SECTION + 1;

/** Profile ids (public ids) of school accounts, by internal id. */
async function publicIdsOfAccounts(
  db: AppDb,
  accountIds: readonly string[],
): Promise<Map<string, string>> {
  if (accountIds.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.schoolAccounts.id, publicId: schema.schoolAccounts.publicId })
    .from(schema.schoolAccounts)
    .where(inArray(schema.schoolAccounts.id, [...new Set(accountIds)]));
  return new Map(rows.map((row) => [row.id, row.publicId]));
}

async function membershipsSection(c: Collector) {
  const rows = await c.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, c.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, c.account.id),
      ),
    )
    .orderBy(asc(schema.learnerMemberships.createdAt))
    .limit(LIMIT);
  const memberships = capped(c, "memberships", rows);
  const productIds = memberships
    .filter((m) => m.entityType === "product")
    .map((m) => m.entityId);
  const communityIds = memberships
    .filter((m) => m.entityType === "community")
    .map((m) => m.entityId);
  const planIds = memberships.flatMap((m) =>
    m.paymentPlanId ? [m.paymentPlanId] : [],
  );
  const products = productIds.length
    ? await c.db
        .select({ publicId: schema.products.publicId, title: schema.products.title })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.schoolId, c.schoolId),
            inArray(schema.products.publicId, productIds),
          ),
        )
    : [];
  const communities = communityIds.length
    ? await c.db
        .select({
          publicId: schema.communities.publicId,
          name: schema.communities.name,
        })
        .from(schema.communities)
        .where(
          and(
            eq(schema.communities.schoolId, c.schoolId),
            inArray(schema.communities.publicId, communityIds),
          ),
        )
    : [];
  const plans = planIds.length
    ? await c.db
        .select({
          publicId: schema.storefrontPlans.publicId,
          name: schema.storefrontPlans.name,
        })
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.schoolId, c.schoolId),
            inArray(schema.storefrontPlans.publicId, planIds),
          ),
        )
    : [];
  const titles = new Map<string, string>([
    ...products.map((p) => [p.publicId, p.title] as const),
    ...communities.map((p) => [p.publicId, p.name] as const),
  ]);
  const planNames = new Map(plans.map((p) => [p.publicId, p.name]));
  const publicIdOf = new Map(memberships.map((m) => [m.id, m.publicId]));
  const out: Row[] = memberships.map((m) => ({
    membershipId: m.publicId,
    type: m.entityType,
    resourceId: m.entityId,
    resourceTitle: titles.get(m.entityId) ?? null,
    plan: m.paymentPlanId ? (planNames.get(m.paymentPlanId) ?? null) : null,
    status: m.status,
    communityRole: m.role,
    joiningReason: m.joiningReason,
    rejectionReason: m.rejectionReason,
    includedInPlan: m.isIncludedInPlan,
    bannedUntil: iso(m.bannedUntil),
    mutedAt: iso(m.mutedAt),
    mutedUntil: iso(m.mutedUntil),
    welcomeEmailSentAt: iso(m.welcomeEmailSentAt),
    welcomeSeenAt: iso(m.welcomeSeenAt),
    onboardingDismissedAt: iso(m.onboardingDismissedAt),
    createdAt: iso(m.createdAt),
    updatedAt: iso(m.updatedAt),
  }));
  return { rows: out, ids: memberships.map((m) => m.id), publicIdOf };
}

async function purchaseSections(c: Collector) {
  const { db, schoolId, account } = c;
  const productOrders = await db
    .select({
      attempt: schema.storefrontCheckoutAttempts,
      title: schema.products.title,
      resourceId: schema.products.publicId,
      plan: schema.storefrontPlans.name,
    })
    .from(schema.storefrontCheckoutAttempts)
    .innerJoin(
      schema.products,
      eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.storefrontCheckoutAttempts.createdAt))
    .limit(LIMIT);
  const communityOrders = await db
    .select({
      attempt: schema.communityCheckoutAttempts,
      title: schema.communities.name,
      resourceId: schema.communities.publicId,
      plan: schema.storefrontPlans.name,
    })
    .from(schema.communityCheckoutAttempts)
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, schoolId),
        eq(schema.communityCheckoutAttempts.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.communityCheckoutAttempts.createdAt))
    .limit(LIMIT);

  const orders = capped(c, "orders", [
    ...productOrders.map((o) => ({ kind: "product" as const, ...o })),
    ...communityOrders.map((o) => ({ kind: "community" as const, ...o })),
  ]);
  const orderPublicId = new Map<string, string>();
  const orderRows: Row[] = orders.map((o) => {
    orderPublicId.set(o.attempt.id, o.attempt.publicId);
    return {
      orderId: o.attempt.publicId,
      type: o.kind,
      resourceId: o.resourceId,
      resourceTitle: o.title,
      plan: o.plan,
      paymentProvider: o.attempt.provider,
      status: o.attempt.status,
      currency: o.attempt.currency,
      amountMinor: o.attempt.amountMinor,
      couponCode: o.attempt.couponCode,
      subtotalAmountMinor: o.attempt.subtotalAmountMinor ?? o.attempt.amountMinor,
      discountAmountMinor: o.attempt.discountAmountMinor,
      providerCheckoutId: o.attempt.providerCheckoutId,
      createdAt: iso(o.attempt.createdAt),
      completedAt: iso(o.attempt.completedAt),
    };
  });

  const productCheckoutIds = productOrders.map((o) => o.attempt.id);
  const communityCheckoutIds = communityOrders.map((o) => o.attempt.id);
  // What each order bought: the plan, and an add-on when the learner took one.
  const [productLines, communityLines] = await Promise.all([
    checkoutItemLinesFor(db, "storefront", productCheckoutIds),
    checkoutItemLinesFor(db, "community", communityCheckoutIds),
  ]);
  const orderItems: Row[] = orders.flatMap((o) =>
    (
      (o.kind === "product" ? productLines : communityLines).get(o.attempt.id) ?? []
    ).map((line) => ({
      orderId: o.attempt.publicId,
      kind: line.kind,
      title: line.title,
      plan: line.planName,
      currency: o.attempt.currency,
      amountMinor: line.amountMinor,
      discountAmountMinor: line.discountAmountMinor,
    })),
  );
  const payments: Row[] = [];
  const invoices: Row[] = [];
  const subscriptions: Row[] = [];
  const refunds: Row[] = [];
  const paymentRow = (
    p: {
      checkoutId: string;
      publicId: string;
      providerPaymentId: string;
      kind: string;
      status: string;
      currency: string;
      amountMinor: number;
      refundedAmountMinor: number;
      couponCode: string | null;
      discountAmountMinor: number;
      occurredAt: Date;
    },
    type: "product" | "community",
  ) => {
    payments.push({
      paymentId: p.publicId,
      orderId: orderPublicId.get(p.checkoutId) ?? null,
      type,
      kind: p.kind,
      status: p.status,
      currency: p.currency,
      amountMinor: p.amountMinor,
      refundedAmountMinor: p.refundedAmountMinor,
      couponCode: p.couponCode,
      discountAmountMinor: p.discountAmountMinor,
      providerPaymentId: p.providerPaymentId,
      occurredAt: iso(p.occurredAt),
    });
    if (p.refundedAmountMinor > 0 || p.status === "refunded") {
      refunds.push({
        paymentId: p.publicId,
        orderId: orderPublicId.get(p.checkoutId) ?? null,
        currency: p.currency,
        refundedAmountMinor: p.refundedAmountMinor,
        fullyRefunded: p.status === "refunded",
        refundedAt: iso(p.occurredAt),
      });
    }
  };
  if (productCheckoutIds.length > 0) {
    const paymentList = await db
      .select()
      .from(schema.storefrontPayments)
      .where(inArray(schema.storefrontPayments.checkoutId, productCheckoutIds));
    const paymentOrder = new Map(paymentList.map((p) => [p.id, p.publicId]));
    for (const p of paymentList) paymentRow(p, "product");
    for (const i of await db
      .select()
      .from(schema.storefrontInvoices)
      .where(inArray(schema.storefrontInvoices.checkoutId, productCheckoutIds))) {
      invoices.push({
        invoiceId: i.publicId,
        orderId: orderPublicId.get(i.checkoutId) ?? null,
        paymentId: i.paymentId ? (paymentOrder.get(i.paymentId) ?? null) : null,
        type: "product",
        status: i.status,
        currency: i.currency,
        amountMinor: i.amountMinor,
        couponCode: i.couponCode,
        discountAmountMinor: i.discountAmountMinor,
        providerInvoiceId: i.providerInvoiceId,
        pdfUrl: i.pdfUrl,
        hostedInvoiceUrl: i.hostedInvoiceUrl,
        issuedAt: iso(i.issuedAt),
        paidAt: iso(i.paidAt),
      });
    }
    for (const s of await db
      .select()
      .from(schema.storefrontSubscriptions)
      .where(inArray(schema.storefrontSubscriptions.checkoutId, productCheckoutIds))) {
      subscriptions.push({
        subscriptionId: s.publicId,
        orderId: orderPublicId.get(s.checkoutId) ?? null,
        type: "product",
        status: s.status,
        providerSubscriptionId: s.providerSubscriptionId,
        currentPeriodEnd: iso(s.currentPeriodEnd),
        cancelAt: iso(s.cancelAt),
        cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        createdAt: iso(s.createdAt),
      });
    }
  }
  if (communityCheckoutIds.length > 0) {
    const paymentList = await db
      .select()
      .from(schema.communityPayments)
      .where(inArray(schema.communityPayments.checkoutId, communityCheckoutIds));
    const paymentOrder = new Map(paymentList.map((p) => [p.id, p.publicId]));
    for (const p of paymentList) paymentRow(p, "community");
    for (const i of await db
      .select()
      .from(schema.communityInvoices)
      .where(inArray(schema.communityInvoices.checkoutId, communityCheckoutIds))) {
      invoices.push({
        invoiceId: i.publicId,
        orderId: orderPublicId.get(i.checkoutId) ?? null,
        paymentId: i.paymentId ? (paymentOrder.get(i.paymentId) ?? null) : null,
        type: "community",
        status: i.status,
        currency: i.currency,
        amountMinor: i.amountMinor,
        couponCode: i.couponCode,
        discountAmountMinor: i.discountAmountMinor,
        providerInvoiceId: i.providerInvoiceId,
        pdfUrl: null,
        hostedInvoiceUrl: null,
        issuedAt: iso(i.issuedAt),
        paidAt: null,
      });
    }
    for (const s of await db
      .select()
      .from(schema.communitySubscriptions)
      .where(inArray(schema.communitySubscriptions.checkoutId, communityCheckoutIds))) {
      subscriptions.push({
        subscriptionId: s.publicId,
        orderId: orderPublicId.get(s.checkoutId) ?? null,
        type: "community",
        status: s.status,
        providerSubscriptionId: s.providerSubscriptionId,
        currentPeriodEnd: iso(s.currentPeriodEnd),
        cancelAt: iso(s.cancelAt),
        cancelAtPeriodEnd: null,
        createdAt: iso(s.createdAt),
      });
    }
  }

  const sessions = await db
    .select({
      session: schema.storefrontCheckoutSessions,
      plan: schema.storefrontPlans.name,
    })
    .from(schema.storefrontCheckoutSessions)
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.storefrontCheckoutSessions.planId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutSessions.schoolId, schoolId),
        eq(schema.storefrontCheckoutSessions.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const checkoutSessions: Row[] = capped(c, "checkoutSessions", sessions).map((s) => ({
    checkoutSessionId: s.session.publicId,
    type: s.session.entityType,
    plan: s.plan,
    status: s.session.status,
    createdAt: iso(s.session.createdAt),
    expiresAt: iso(s.session.expiresAt),
  }));

  const trialUsages = await db
    .select()
    .from(schema.learnerTrialUsages)
    .where(
      and(
        eq(schema.learnerTrialUsages.schoolId, schoolId),
        eq(schema.learnerTrialUsages.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.learnerTrialUsages.createdAt))
    .limit(LIMIT);
  const freeTrials: Row[] = capped(c, "freeTrials", trialUsages).map((usage) => ({
    type: usage.entityType,
    resourceId: usage.entityId,
    status: usage.status,
    createdAt: iso(usage.createdAt),
    updatedAt: iso(usage.updatedAt),
  }));

  return {
    orders: orderRows,
    orderItems,
    payments,
    invoices,
    subscriptions,
    refunds,
    checkoutSessions,
    freeTrials,
  };
}

async function learningSections(
  c: Collector,
  membership: { ids: string[]; publicIdOf: Map<string, string> },
) {
  const { db, schoolId, account } = c;
  const lessonProgress: Row[] = [];
  const scorm: Row[] = [];
  const dripEmails: Row[] = [];
  if (membership.ids.length > 0) {
    const progress = await db
      .select({
        row: schema.lessonProgress,
        lessonId: schema.lessons.publicId,
        lesson: schema.lessons.title,
        productId: schema.products.publicId,
        product: schema.products.title,
      })
      .from(schema.lessonProgress)
      .innerJoin(schema.lessons, eq(schema.lessons.id, schema.lessonProgress.lessonId))
      .innerJoin(schema.products, eq(schema.products.id, schema.lessons.productId))
      .where(
        and(
          eq(schema.lessonProgress.schoolId, schoolId),
          inArray(schema.lessonProgress.membershipId, membership.ids),
        ),
      )
      .orderBy(asc(schema.lessonProgress.startedAt))
      .limit(LIMIT);
    for (const p of capped(c, "lessonProgress", progress)) {
      lessonProgress.push({
        membershipId: membership.publicIdOf.get(p.row.membershipId) ?? null,
        productId: p.productId,
        productTitle: p.product,
        lessonId: p.lessonId,
        lessonTitle: p.lesson,
        startedAt: iso(p.row.startedAt),
        completedAt: iso(p.row.completedAt),
      });
    }
    const scormStates = await db
      .select({
        row: schema.scormRuntimeStates,
        lessonId: schema.lessons.publicId,
        lesson: schema.lessons.title,
      })
      .from(schema.scormRuntimeStates)
      .innerJoin(
        schema.lessons,
        eq(schema.lessons.id, schema.scormRuntimeStates.lessonId),
      )
      .where(
        and(
          eq(schema.scormRuntimeStates.schoolId, schoolId),
          inArray(schema.scormRuntimeStates.membershipId, membership.ids),
        ),
      )
      .limit(LIMIT);
    for (const s of capped(c, "scorm", scormStates)) {
      scorm.push({
        membershipId: membership.publicIdOf.get(s.row.membershipId) ?? null,
        lessonId: s.lessonId,
        lessonTitle: s.lesson,
        state: s.row.state,
        updatedAt: iso(s.row.updatedAt),
      });
    }
    const drips = await db
      .select({
        row: schema.sectionDripEmailDeliveries,
        section: schema.productSections.title,
      })
      .from(schema.sectionDripEmailDeliveries)
      .innerJoin(
        schema.productSections,
        eq(schema.productSections.id, schema.sectionDripEmailDeliveries.sectionId),
      )
      .where(
        and(
          eq(schema.sectionDripEmailDeliveries.schoolId, schoolId),
          inArray(schema.sectionDripEmailDeliveries.membershipId, membership.ids),
        ),
      )
      .limit(LIMIT);
    for (const d of capped(c, "dripEmails", drips)) {
      dripEmails.push({
        membershipId: membership.publicIdOf.get(d.row.membershipId) ?? null,
        section: d.section,
        sentAt: iso(d.row.createdAt),
      });
    }
  }
  const evaluations = await db
    .select({
      row: schema.lessonEvaluations,
      lessonId: schema.lessons.publicId,
      lesson: schema.lessons.title,
      productId: schema.products.publicId,
      product: schema.products.title,
    })
    .from(schema.lessonEvaluations)
    .innerJoin(schema.lessons, eq(schema.lessons.id, schema.lessonEvaluations.lessonId))
    .innerJoin(schema.products, eq(schema.products.id, schema.lessons.productId))
    .where(
      and(
        eq(schema.lessonEvaluations.schoolId, schoolId),
        eq(schema.lessonEvaluations.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.lessonEvaluations.createdAt))
    .limit(LIMIT);
  const quizResults: Row[] = capped(c, "quizResults", evaluations).map((e) => ({
    productId: e.productId,
    productTitle: e.product,
    lessonId: e.lessonId,
    lessonTitle: e.lesson,
    quizId: e.row.quizId,
    passed: e.row.pass,
    score: e.row.score,
    passingGrade: e.row.passingGrade,
    // Chosen option IDs per question ID; null for attempts saved before
    // answers were kept.
    answers: e.row.answers ?? null,
    attemptedAt: iso(e.row.createdAt),
  }));
  if (quizResults.some((result) => result.answers === null)) {
    c.notices.push({
      section: "quizResults",
      message:
        "Quiz attempts made before CourseLit kept answers hold only the result (passed, score, pass mark), not the answers the learner gave.",
    });
  }

  const certificateRows = await db
    .select({
      row: schema.certificates,
      productId: schema.products.publicId,
      product: schema.products.title,
    })
    .from(schema.certificates)
    .innerJoin(schema.products, eq(schema.products.id, schema.certificates.productId))
    .where(
      and(
        eq(schema.certificates.schoolId, schoolId),
        eq(schema.certificates.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const certificates: Row[] = capped(c, "certificates", certificateRows).map((r) => ({
    certificateId: r.row.publicId,
    verificationId: r.row.verificationId,
    productId: r.productId,
    productTitle: r.product,
    issuedAt: iso(r.row.issuedAt),
    revokedAt: iso(r.row.revokedAt),
  }));

  const downloadRows = await db
    .select({
      row: schema.downloadLinks,
      productId: schema.products.publicId,
      product: schema.products.title,
    })
    .from(schema.downloadLinks)
    .innerJoin(schema.products, eq(schema.products.id, schema.downloadLinks.productId))
    .where(
      and(
        eq(schema.downloadLinks.schoolId, schoolId),
        eq(schema.downloadLinks.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.downloadLinks.createdAt))
    .limit(LIMIT);
  const downloads: Row[] = capped(c, "downloads", downloadRows).map((d) => ({
    productId: d.productId,
    productTitle: d.product,
    requestedAt: iso(d.row.createdAt),
    expiresAt: iso(d.row.expiresAt),
    used: d.row.consumed,
  }));

  return { lessonProgress, scorm, dripEmails, quizResults, certificates, downloads };
}

async function communitySections(c: Collector) {
  const { db, schoolId, account } = c;
  const communityRows = await db
    .select({ id: schema.communities.id, publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, schoolId));
  const communityPublicId = new Map(communityRows.map((r) => [r.id, r.publicId]));

  const posts = await db
    .select()
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.communityPosts.createdAt))
    .limit(LIMIT);
  const ownPosts = capped(c, "communityPosts", posts);
  const postSpaceIds = [
    ...new Set(ownPosts.flatMap((p) => (p.spaceId ? [p.spaceId] : []))),
  ];
  const postSpaces = new Map(
    (postSpaceIds.length > 0
      ? await db
          .select({
            id: schema.spaces.id,
            publicId: schema.spaces.publicId,
            name: schema.spaces.name,
          })
          .from(schema.spaces)
          .where(inArray(schema.spaces.id, postSpaceIds))
      : []
    ).map((space) => [space.id, space]),
  );
  const comments = await db
    .select({ row: schema.communityComments, postId: schema.communityPosts.publicId })
    .from(schema.communityComments)
    .innerJoin(
      schema.communityPosts,
      eq(schema.communityPosts.id, schema.communityComments.postId),
    )
    .where(
      and(
        eq(schema.communityComments.schoolId, schoolId),
        eq(schema.communityComments.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.communityComments.createdAt))
    .limit(LIMIT);
  const ownComments = capped(c, "communityComments", comments);
  const parentIds = ownComments.flatMap((r) =>
    r.row.parentCommentId ? [r.row.parentCommentId] : [],
  );
  const parents = parentIds.length
    ? await db
        .select({
          id: schema.communityComments.id,
          publicId: schema.communityComments.publicId,
        })
        .from(schema.communityComments)
        .where(
          and(
            eq(schema.communityComments.schoolId, schoolId),
            inArray(schema.communityComments.id, parentIds),
          ),
        )
    : [];
  const parentPublicId = new Map(parents.map((p) => [p.id, p.publicId]));

  const communityPosts: Row[] = ownPosts.map((p) => ({
    postId: p.publicId,
    communityId: communityPublicId.get(p.communityId) ?? null,
    title: p.title,
    content: p.content,
    spaceId: p.spaceId ? (postSpaces.get(p.spaceId)?.publicId ?? null) : null,
    spaceName: p.spaceId ? (postSpaces.get(p.spaceId)?.name ?? null) : null,
    gifUrls: p.gifUrls,
    videoUrls: p.videoUrls,
    // The learner's own poll, without anyone's votes.
    poll: p.poll
      ? {
          question: p.poll.question,
          options: p.poll.options.map((option) => option.label),
          multipleChoice: p.poll.multipleChoice,
          endsAt: p.poll.endsAt,
          closedAt: p.poll.closedAt,
        }
      : null,
    createdAt: iso(p.createdAt),
    editedAt: iso(p.editedAt),
    deletedAt: iso(p.deletedAt),
  }));
  const communityComments: Row[] = ownComments.map((r) => ({
    commentId: r.row.publicId,
    postId: r.postId,
    // Only the id of the comment replied to: its words belong to someone else.
    inReplyToCommentId: r.row.parentCommentId
      ? (parentPublicId.get(r.row.parentCommentId) ?? null)
      : null,
    content: r.row.content,
    createdAt: iso(r.row.createdAt),
    editedAt: iso(r.row.editedAt),
    deletedAt: iso(r.row.deletedAt),
  }));

  // Reactions and reports name their target by internal id; give its public id.
  const reactions = await db
    .select()
    .from(schema.communityReactions)
    .where(
      and(
        eq(schema.communityReactions.schoolId, schoolId),
        eq(schema.communityReactions.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const reports = await db
    .select()
    .from(schema.communityReports)
    .where(
      and(
        eq(schema.communityReports.schoolId, schoolId),
        eq(schema.communityReports.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const targetIds = [
    ...reactions.map((r) => r.entityId),
    ...reports.map((r) => r.contentId),
  ];
  const postTargets = targetIds.length
    ? await db
        .select({
          id: schema.communityPosts.id,
          publicId: schema.communityPosts.publicId,
        })
        .from(schema.communityPosts)
        .where(
          and(
            eq(schema.communityPosts.schoolId, schoolId),
            inArray(schema.communityPosts.id, targetIds),
          ),
        )
    : [];
  const commentTargets = targetIds.length
    ? await db
        .select({
          id: schema.communityComments.id,
          publicId: schema.communityComments.publicId,
        })
        .from(schema.communityComments)
        .where(
          and(
            eq(schema.communityComments.schoolId, schoolId),
            inArray(schema.communityComments.id, targetIds),
          ),
        )
    : [];
  const targetPublicId = new Map<string, string>([
    ...postTargets.map((t) => [t.id, t.publicId] as const),
    ...commentTargets.map((t) => [t.id, t.publicId] as const),
  ]);
  const communityReactions: Row[] = capped(c, "communityReactions", reactions).map(
    (r) => ({
      communityId: communityPublicId.get(r.communityId) ?? null,
      targetType: r.entityType,
      targetId: targetPublicId.get(r.entityId) ?? null,
      emoji: r.emoji,
    }),
  );
  const communityReports: Row[] = capped(c, "communityReports", reports).map((r) => ({
    reportId: r.publicId,
    communityId: communityPublicId.get(r.communityId) ?? null,
    targetType: r.contentType,
    targetId: targetPublicId.get(r.contentId) ?? null,
    reason: r.reason,
    status: r.status,
    reportedAt: iso(r.createdAt),
  }));

  // The options the learner picked in polls, by their words, never anyone else's picks.
  const pollVotes = await db
    .select({
      postId: schema.communityPosts.publicId,
      poll: schema.communityPosts.poll,
      optionId: schema.communityPollVotes.optionId,
      votedAt: schema.communityPollVotes.createdAt,
    })
    .from(schema.communityPollVotes)
    .innerJoin(
      schema.communityPosts,
      eq(schema.communityPosts.id, schema.communityPollVotes.postId),
    )
    .where(
      and(
        eq(schema.communityPollVotes.schoolId, schoolId),
        eq(schema.communityPollVotes.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const communityPollVotes: Row[] = capped(c, "communityPollVotes", pollVotes).map(
    (v) => ({
      postId: v.postId,
      option:
        v.poll?.options.find((option) => option.id === v.optionId)?.label ?? null,
      votedAt: iso(v.votedAt),
    }),
  );

  const subscriptions = await db
    .select({ postId: schema.communityPosts.publicId })
    .from(schema.communityPostSubscribers)
    .innerJoin(
      schema.communityPosts,
      eq(schema.communityPosts.id, schema.communityPostSubscribers.postId),
    )
    .where(
      and(
        eq(schema.communityPostSubscribers.schoolId, schoolId),
        eq(schema.communityPostSubscribers.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const communityPostSubscriptions: Row[] = capped(
    c,
    "communityPostSubscriptions",
    subscriptions,
  ).map((s) => ({ postId: s.postId }));

  // Posts the learner saved to read later.
  const savedRows = await db
    .select({ postId: schema.communityPosts.publicId, savedAt: schema.communitySavedPosts.savedAt })
    .from(schema.communitySavedPosts)
    .innerJoin(
      schema.communityPosts,
      eq(schema.communityPosts.id, schema.communitySavedPosts.postId),
    )
    .where(
      and(
        eq(schema.communitySavedPosts.schoolId, schoolId),
        eq(schema.communitySavedPosts.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const savedPosts: Row[] = capped(c, "savedPosts", savedRows).map((s) => ({
    postId: s.postId,
    savedAt: iso(s.savedAt),
  }));

  // The learner's points ledger (#993): every award and every take-back.
  const pointRows = await db
    .select({
      action: schema.communityPointEvents.action,
      points: schema.communityPointEvents.points,
      day: schema.communityPointEvents.day,
      revokesId: schema.communityPointEvents.revokesId,
      createdAt: schema.communityPointEvents.createdAt,
    })
    .from(schema.communityPointEvents)
    .where(
      and(
        eq(schema.communityPointEvents.schoolId, schoolId),
        eq(schema.communityPointEvents.schoolAccountId, account.id),
      ),
    )
    // An award comes before its take-back even when both share a timestamp.
    .orderBy(
      schema.communityPointEvents.createdAt,
      sql`${schema.communityPointEvents.revokesId} is not null`,
      schema.communityPointEvents.id,
    )
    .limit(LIMIT);
  const communityPoints: Row[] = capped(c, "communityPoints", pointRows).map((p) => ({
    action: p.action,
    points: p.points,
    day: p.day,
    takenBack: p.revokesId !== null,
    at: iso(p.createdAt),
  }));

  // The challenges the learner joined, and when they completed them.
  const challengeRows = await db
    .select({
      challengeId: schema.communityChallenges.publicId,
      title: schema.communityChallenges.title,
      joinedAt: schema.communityChallengeParticipants.joinedAt,
      completedAt: schema.communityChallengeParticipants.completedAt,
    })
    .from(schema.communityChallengeParticipants)
    .innerJoin(
      schema.communityChallenges,
      eq(schema.communityChallenges.id, schema.communityChallengeParticipants.challengeId),
    )
    .where(
      and(
        eq(schema.communityChallengeParticipants.schoolId, schoolId),
        eq(schema.communityChallengeParticipants.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const communityChallenges: Row[] = capped(c, "communityChallenges", challengeRows).map(
    (r) => ({
      challengeId: r.challengeId,
      title: r.title,
      joinedAt: iso(r.joinedAt),
      completedAt: r.completedAt ? iso(r.completedAt) : null,
    }),
  );

  // Posts and comments the learner was @mentioned in (and told about).
  const mentions = await db
    .select({
      postId: schema.communityPosts.publicId,
      commentId: schema.communityComments.publicId,
      mentionedAt: schema.communityMentions.createdAt,
    })
    .from(schema.communityMentions)
    .innerJoin(
      schema.communityPosts,
      eq(schema.communityPosts.id, schema.communityMentions.postId),
    )
    .leftJoin(
      schema.communityComments,
      eq(schema.communityComments.id, schema.communityMentions.commentId),
    )
    .where(
      and(
        eq(schema.communityMentions.schoolId, schoolId),
        eq(schema.communityMentions.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const communityMentions: Row[] = capped(c, "communityMentions", mentions).map((m) => ({
    postId: m.postId,
    commentId: m.commentId,
    mentionedAt: iso(m.mentionedAt),
  }));

  const follows = await db
    .select({
      spaceId: schema.spaces.publicId,
      space: schema.spaces.name,
      row: schema.spaceFollowers,
    })
    .from(schema.spaceFollowers)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.spaceFollowers.spaceId))
    .where(
      and(
        eq(schema.spaceFollowers.schoolId, schoolId),
        eq(schema.spaceFollowers.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const spaceFollows: Row[] = capped(c, "spaceFollows", follows).map((f) => ({
    spaceId: f.spaceId,
    spaceName: f.space,
    followedAt: iso(f.row.createdAt),
  }));

  // Spaces the learner chose to stop following, which auto-follow leaves alone.
  const unfollows = await db
    .select({
      spaceId: schema.spaces.publicId,
      space: schema.spaces.name,
      row: schema.spaceUnfollows,
    })
    .from(schema.spaceUnfollows)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.spaceUnfollows.spaceId))
    .where(
      and(
        eq(schema.spaceUnfollows.schoolId, schoolId),
        eq(schema.spaceUnfollows.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const spaceUnfollows: Row[] = capped(c, "spaceUnfollows", unfollows).map((u) => ({
    spaceId: u.spaceId,
    spaceName: u.space,
    unfollowedAt: iso(u.row.createdAt),
  }));

  // When the learner last opened their home feed (no space) or a space's feed.
  const visits = await db
    .select({
      spaceId: schema.spaces.publicId,
      space: schema.spaces.name,
      row: schema.spaceFeedVisits,
    })
    .from(schema.spaceFeedVisits)
    .leftJoin(schema.spaces, eq(schema.spaces.id, schema.spaceFeedVisits.spaceId))
    .where(
      and(
        eq(schema.spaceFeedVisits.schoolId, schoolId),
        eq(schema.spaceFeedVisits.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const feedVisits: Row[] = capped(c, "feedVisits", visits).map((v) => ({
    spaceId: v.spaceId,
    spaceName: v.space,
    lastSeenAt: iso(v.row.seenAt),
  }));

  const profiles = await db
    .select({
      communityId: schema.communities.publicId,
      community: schema.communities.name,
      profileFields: schema.communities.profileFields,
      row: schema.communityMemberProfiles,
    })
    .from(schema.communityMemberProfiles)
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityMemberProfiles.communityId),
    )
    .where(
      and(
        eq(schema.communityMemberProfiles.schoolId, schoolId),
        eq(schema.communityMemberProfiles.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  // One row per answer, so the CSV stays flat; a profile with no answers
  // still gets a row for its directory choice.
  const communityProfiles: Row[] = capped(c, "communityProfiles", profiles).flatMap<Row>(
    (p) => {
      const base = {
        communityId: p.communityId,
        communityName: p.community,
        showInDirectory: p.row.showInDirectory,
        updatedAt: iso(p.row.updatedAt),
      };
      const labels = new Map(
        (Array.isArray(p.profileFields) ? p.profileFields : []).map((field) => [
          field.id,
          field.label,
        ]),
      );
      const answers = Object.entries(p.row.customFields ?? {});
      if (answers.length === 0) return [{ ...base, field: null, answer: null }];
      return answers.map(([id, answer]) => ({
        ...base,
        field: labels.get(id) ?? id,
        answer,
      }));
    },
  );
  const rsvps = await db
    .select({
      eventId: schema.events.publicId,
      event: schema.events.title,
      startsAt: schema.events.startsAt,
      row: schema.eventRsvps,
    })
    .from(schema.eventRsvps)
    .innerJoin(schema.events, eq(schema.events.id, schema.eventRsvps.eventId))
    .where(
      and(
        eq(schema.eventRsvps.schoolId, schoolId),
        eq(schema.eventRsvps.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const eventRsvps: Row[] = capped(c, "eventRsvps", rsvps).map((r) => ({
    eventId: r.eventId,
    eventTitle: r.event,
    eventStartsAt: iso(r.startsAt),
    response: r.row.response,
    goingSince: iso(r.row.goingSince),
    reminder24hSentAt: iso(r.row.reminder24hSentAt),
    reminder1hSentAt: iso(r.row.reminder1hSentAt),
    answeredAt: iso(r.row.createdAt),
    updatedAt: iso(r.row.updatedAt),
  }));
  // What the community's moderators did about the learner. Who acted is left
  // out: it is about the moderator, not the learner.
  const moderation = await db
    .select({
      communityId: schema.communities.publicId,
      row: schema.communityModerationActions,
    })
    .from(schema.communityModerationActions)
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityModerationActions.communityId),
    )
    .where(
      and(
        eq(schema.communityModerationActions.schoolId, schoolId),
        eq(schema.communityModerationActions.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.communityModerationActions.createdAt))
    .limit(LIMIT);
  const communityModeration: Row[] = capped(c, "communityModeration", moderation).map(
    (m) => ({
      communityId: m.communityId,
      action: m.row.action,
      reason: m.row.reason,
      expiresAt: iso(m.row.expiresAt),
      removedPosts: m.row.removedPosts,
      removedComments: m.row.removedComments,
      at: iso(m.row.createdAt),
    }),
  );

  // Direct messages: the learner's conversations, the messages they wrote
  // (not the other person's words), and whom they blocked.
  const conversationRows = await db
    .select()
    .from(schema.communityConversations)
    .where(
      and(
        eq(schema.communityConversations.schoolId, schoolId),
        or(
          eq(schema.communityConversations.firstAccountId, account.id),
          eq(schema.communityConversations.secondAccountId, account.id),
        ),
      ),
    )
    .orderBy(asc(schema.communityConversations.createdAt))
    .limit(LIMIT);
  const counterpartIds = await publicIdsOfAccounts(
    db,
    conversationRows.map((row) =>
      row.firstAccountId === account.id ? row.secondAccountId : row.firstAccountId,
    ),
  );
  const directMessageConversations: Row[] = capped(
    c,
    "directMessageConversations",
    conversationRows,
  ).map((row) => {
    const mine = row.firstAccountId === account.id;
    const other = mine ? row.secondAccountId : row.firstAccountId;
    return {
      conversationId: row.publicId,
      withMemberId: counterpartIds.get(other) ?? null,
      startedAt: iso(row.createdAt),
      lastMessageAt: iso(row.lastMessageAt),
      lastReadAt: iso(mine ? row.firstReadAt : row.secondReadAt),
    };
  });
  const sentMessages = await db
    .select({
      conversationId: schema.communityConversations.publicId,
      row: schema.communityDirectMessages,
    })
    .from(schema.communityDirectMessages)
    .innerJoin(
      schema.communityConversations,
      eq(schema.communityConversations.id, schema.communityDirectMessages.conversationId),
    )
    .where(
      and(
        eq(schema.communityDirectMessages.schoolId, schoolId),
        eq(schema.communityDirectMessages.senderAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.communityDirectMessages.createdAt))
    .limit(LIMIT);
  const directMessages: Row[] = capped(c, "directMessages", sentMessages).map((m) => ({
    conversationId: m.conversationId,
    messageId: m.row.publicId,
    content: m.row.content,
    sentAt: iso(m.row.createdAt),
    removedByModeratorAt: iso(m.row.deletedAt),
  }));
  const blockRows = await db
    .select({
      memberId: schema.schoolAccounts.publicId,
      blockedAt: schema.communityMemberBlocks.createdAt,
    })
    .from(schema.communityMemberBlocks)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.communityMemberBlocks.blockedAccountId),
    )
    .where(
      and(
        eq(schema.communityMemberBlocks.schoolId, schoolId),
        eq(schema.communityMemberBlocks.blockerAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const memberBlocks: Row[] = capped(c, "memberBlocks", blockRows).map((b) => ({
    memberId: b.memberId,
    blockedAt: iso(b.blockedAt),
  }));

  return {
    communityPosts,
    communityComments,
    communityReactions,
    communityPollVotes,
    communityReports,
    communityPostSubscriptions,
    savedPosts,
    communityPoints,
    communityChallenges,
    communityMentions,
    spaceFollows,
    spaceUnfollows,
    feedVisits,
    communityProfiles,
    eventRsvps,
    communityModeration,
    directMessageConversations,
    directMessages,
    memberBlocks,
  };
}

async function uploadsAndSettings(c: Collector) {
  const { db, schoolId, account } = c;
  const files = await db
    .select()
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, schoolId),
        eq(schema.media.createdBySchoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.media.createdAt))
    .limit(LIMIT);
  const uploads: Row[] = (await withFreshLinks(capped(c, "uploads", files))).map((f) => ({
    fileId: f.publicId,
    fileName: f.fileName,
    mimeType: f.mimeType,
    byteSize: f.byteSize,
    kind: f.kind,
    category: f.category,
    access: f.accessPolicy,
    url: f.canonicalUrl,
    uploadedAt: iso(f.createdAt),
  }));
  if (uploads.length > 0) {
    c.notices.push({
      section: "uploads",
      message:
        "The files themselves are not in this archive. Each row has a link; for a private file, ask the school to send it from its media library.",
    });
  }

  const notificationRows = await db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolId, schoolId),
        eq(schema.notifications.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.notifications.createdAt))
    .limit(LIMIT);
  const notifications: Row[] = capped(c, "notifications", notificationRows).map(
    (n) => ({
      notificationId: n.publicId,
      type: n.type,
      link: n.href,
      readAt: iso(n.readAt),
      createdAt: iso(n.createdAt),
    }),
  );
  if (notifications.length > 0) {
    c.notices.push({
      section: "notifications",
      message:
        "Only the type, link and times of each notification are included. Their text can name other people, for example a sale alert names the buyer.",
    });
  }

  const preferenceRows = await db
    .select()
    .from(schema.learnerNotificationPreferences)
    .where(
      and(
        eq(schema.learnerNotificationPreferences.schoolId, schoolId),
        eq(schema.learnerNotificationPreferences.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const notificationPreferences: Row[] = capped(
    c,
    "notificationPreferences",
    preferenceRows,
  ).map((p) => ({
    type: p.type,
    inApp: p.appEnabled,
    email: p.emailEnabled,
    updatedAt: iso(p.updatedAt),
  }));

  const settingsRows = await db
    .select()
    .from(schema.learnerNotificationSettings)
    .where(
      and(
        eq(schema.learnerNotificationSettings.schoolId, schoolId),
        eq(schema.learnerNotificationSettings.schoolAccountId, account.id),
      ),
    )
    .limit(1);
  const notificationSettings: Row[] = settingsRows.map((s) => ({
    emailDelivery: s.emailDelivery,
    lastDigestAt: iso(s.lastDigestAt),
    updatedAt: iso(s.updatedAt),
  }));

  const digestRows = await db
    .select()
    .from(schema.learnerNotificationDigestItems)
    .where(
      and(
        eq(schema.learnerNotificationDigestItems.schoolId, schoolId),
        eq(schema.learnerNotificationDigestItems.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.learnerNotificationDigestItems.createdAt))
    .limit(LIMIT);
  // Like notifications, only the type, link and times: the text names other people.
  const notificationDigest: Row[] = capped(c, "notificationDigest", digestRows).map(
    (d) => ({
      notificationId: d.notificationId,
      type: d.type,
      link: d.href,
      createdAt: iso(d.createdAt),
      digestedAt: iso(d.digestedAt),
      included: d.included,
    }),
  );
  return {
    uploads,
    notifications,
    notificationPreferences,
    notificationSettings,
    notificationDigest,
  };
}

async function accountSections(c: Collector) {
  const { db, schoolId, account } = c;
  const sessions = await db
    .select()
    .from(schema.schoolSessions)
    .where(
      and(
        eq(schema.schoolSessions.schoolId, schoolId),
        eq(schema.schoolSessions.schoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.schoolSessions.createdAt))
    .limit(LIMIT);
  // Only that a session existed, never its token.
  const signInSessions: Row[] = capped(c, "signInSessions", sessions).map((s) => ({
    method: s.authenticationMethod,
    signedInAt: iso(s.authenticatedAt),
    expiresAt: iso(s.expiresAt),
  }));

  const identities = await db
    .select({
      row: schema.schoolSsoIdentities,
      connection: schema.schoolSsoConnections.displayName,
    })
    .from(schema.schoolSsoIdentities)
    .innerJoin(
      schema.schoolSsoConnections,
      eq(schema.schoolSsoConnections.id, schema.schoolSsoIdentities.connectionId),
    )
    .where(
      and(
        eq(schema.schoolSsoConnections.schoolId, schoolId),
        eq(schema.schoolSsoIdentities.schoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const ssoIdentities: Row[] = capped(c, "ssoIdentities", identities).map((i) => ({
    connection: i.connection,
    issuer: i.row.issuer,
    subject: i.row.subject,
    email: i.row.lastEmail,
    linkedAt: iso(i.row.createdAt),
    lastSignedInAt: iso(i.row.lastSignedInAt),
  }));

  const ssoEvents = await db
    .select()
    .from(schema.schoolSsoEvents)
    .where(
      and(
        eq(schema.schoolSsoEvents.schoolId, schoolId),
        eq(schema.schoolSsoEvents.actorSchoolAccountId, account.id),
      ),
    )
    .orderBy(asc(schema.schoolSsoEvents.createdAt))
    .limit(LIMIT);
  const ssoSignInEvents: Row[] = capped(c, "ssoSignInEvents", ssoEvents).map((e) => ({
    action: e.action,
    reason: e.reason,
    at: iso(e.createdAt),
  }));

  // Cookie banner decisions on the school's website, each with what the
  // banner showed at that revision.
  const consentRows = await learnerCookieConsents(db, {
    schoolId,
    schoolAccountId: account.id,
    limit: LIMIT,
    oldestFirst: true,
  });
  const cookieConsents: Row[] = capped(c, "cookieConsents", consentRows).map(
    (entry) => ({
      consentId: entry.consentId,
      action: entry.action,
      categories: entry.categories,
      revision: entry.revision,
      shown: entry.shown,
      anonymizedIp: entry.anonymizedIp,
      userAgent: entry.userAgent,
      at: entry.recordedAt,
    }),
  );

  const staff = await db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, account.id),
      ),
    )
    .limit(1);
  const teamRole: Row[] = staff.map((m) => ({
    owner: m.isOwner,
    preset: m.presetId,
    permissions: m.permissions,
    since: iso(m.createdAt),
  }));
  const staffPrefs = staff.length
    ? await db
        .select()
        .from(schema.staffNotificationPreferences)
        .where(
          and(
            eq(schema.staffNotificationPreferences.schoolId, schoolId),
            eq(schema.staffNotificationPreferences.membershipId, staff[0]!.id),
          ),
        )
    : [];
  const teamNotificationPreferences: Row[] = staffPrefs.map((p) => ({
    type: p.type,
    inApp: p.appEnabled,
    email: p.emailEnabled,
  }));

  // Invitations to join the team that were addressed to them. Ones they sent
  // hold other people's email addresses, so they are never read.
  const invitationRows = await db
    .select()
    .from(schema.invitations)
    .where(
      and(
        eq(schema.invitations.schoolId, schoolId),
        or(
          sql`lower(${schema.invitations.normalizedEmail}) = lower(${account.email})`,
          eq(schema.invitations.acceptedBySchoolAccountId, account.id),
        ),
      ),
    )
    .limit(LIMIT);
  const teamInvitations: Row[] = capped(c, "teamInvitations", invitationRows).map(
    (i) => ({
      status: i.status,
      permissions: i.permissions,
      preset: i.presetId,
      invitedAt: iso(i.createdAt),
      expiresAt: iso(i.expiresAt),
      acceptedAt: iso(i.acceptedAt),
      rejectedAt: iso(i.rejectedAt),
      revokedAt: iso(i.revokedAt),
    }),
  );

  const posts = await db
    .select()
    .from(schema.blogPosts)
    .where(
      and(
        eq(schema.blogPosts.schoolId, schoolId),
        eq(schema.blogPosts.authorSchoolAccountId, account.id),
      ),
    )
    .limit(LIMIT);
  const blogPosts: Row[] = capped(c, "blogPosts", posts).map((p) => ({
    postId: p.publicId,
    slug: p.slug,
    title: p.title ?? p.draftTitle,
    publishedAt: iso(p.publishedAt),
    createdAt: iso(p.createdAt),
  }));

  const activityRows = await db
    .select()
    .from(schema.activities)
    .where(
      and(
        eq(schema.activities.schoolId, schoolId),
        or(
          eq(schema.activities.actorId, account.id),
          eq(schema.activities.actorId, account.publicId),
          eq(schema.activities.entityId, account.publicId),
        ),
      ),
    )
    .orderBy(asc(schema.activities.createdAt))
    .limit(LIMIT);
  const activity: Row[] = capped(c, "activity", activityRows).map((a) => {
    const metadata = Object.fromEntries(
      Object.entries(a.metadata).filter(([key]) =>
        EXPORTABLE_ACTIVITY_METADATA.includes(key),
      ),
    );
    return {
      type: a.type,
      relatedId: a.entityId === account.publicId ? null : a.entityId,
      details: metadata,
      at: iso(a.createdAt),
    };
  });

  const authAccounts = await db
    .select({
      providerId: schema.account.providerId,
      createdAt: schema.account.createdAt,
    })
    .from(schema.account)
    .where(eq(schema.account.userId, account.userId));
  const loginMethods: Row[] = authAccounts.map((a) => ({
    method: a.providerId === "credential" ? "password" : a.providerId,
    addedAt: iso(a.createdAt),
  }));

  // Mail the platform sent to this address for the school (sign-in codes,
  // receipts, notices). Bodies are left out: a sign-in code mail holds a code.
  const mailJobs = await db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, schoolId),
        eq(schema.integrationOutboxJobs.type, "send_system_email"),
        sql`lower(${schema.integrationOutboxJobs.payload}->>'to') = lower(${account.email})`,
      ),
    )
    .orderBy(asc(schema.integrationOutboxJobs.createdAt))
    .limit(LIMIT);
  const emails: Row[] = capped(c, "emails", mailJobs).map((j) => ({
    subject: String((j.payload as { subject?: unknown }).subject ?? ""),
    kind: String((j.payload as { stream?: unknown }).stream ?? "transactional"),
    status: j.status,
    queuedAt: iso(j.createdAt),
  }));
  if (emails.length > 0) {
    c.notices.push({
      section: "emails",
      message:
        "The subject, kind, status and time of each email the school sent through CourseLit. The text of the emails is not included, because some contain one-time sign-in codes.",
    });
  }
  return {
    signInSessions,
    ssoIdentities,
    ssoSignInEvents,
    cookieConsents,
    teamRole,
    teamNotificationPreferences,
    teamInvitations,
    blogPosts,
    activity,
    loginMethods,
    emails,
  };
}

async function mailingSections(c: Collector, mail: LearnerMailSource | null) {
  const marketing: Record<string, unknown> = {
    subscribed: null,
    tags: null,
    customFields: null,
    contactCreatedAt: null,
  };
  const marketingEmails: Row[] = [];
  const marketingEvents: Row[] = [];
  // Null when the mailing service couldn't be asked; the activity log stands in.
  let marketingConsent: Row[] | null = null;
  if (!mail) {
    c.notices.push({
      section: "marketing",
      message:
        "The mailing service holds no contact for this learner, or is not connected, so no subscription status, tags or email history are included.",
    });
    return { marketing, marketingEmails, marketingEvents, marketingConsent };
  }
  try {
    const contact = await mail.getContact();
    marketing.subscribed = contact.subscribed;
    marketing.tags = contact.tags;
    marketing.customFields = contact.customFields;
    marketing.contactCreatedAt = contact.createdAt;
  } catch {
    c.notices.push({
      section: "marketing",
      message:
        "The mailing service could not be reached, so subscription status and tags are missing. Try again.",
    });
    return { marketing, marketingEmails, marketingEvents, marketingConsent };
  }
  try {
    // Each opt-in and opt-out as the mailing service recorded it: when, how,
    // where, and the wording the learner agreed to.
    marketingConsent = (await mail.listConsent()).map((event) => ({
      action: event.action,
      channel: event.channel,
      source: event.source,
      wording: event.wording,
      madeBy:
        event.actorType === "contact"
          ? "learner"
          : event.actorType === "system"
            ? "mailing_service"
            : "school",
      ipAddress: event.ipAddress,
      userAgent: event.userAgent,
      doubleOptIn: event.doubleOptIn,
      recordedAt: event.recordedAt,
      consentedAt: event.consentedAt,
    }));
  } catch {
    c.notices.push({
      section: "marketingConsent",
      message:
        "The mailing service could not be reached, so the marketing consent records are missing; the profile lists subscribe and unsubscribe activity instead. Try again.",
    });
  }
  try {
    for (const d of capped(c, "marketingEmails", await mail.listDeliveries())) {
      marketingEmails.push({
        email: d.sequenceTitle,
        kind: d.sequenceType,
        outcome: d.outcome,
        sentAt: d.createdAt,
      });
    }
    for (let page = 1; page <= MAX_EVENT_PAGES; page += 1) {
      const result = await mail.listEvents(page);
      for (const e of result.items) {
        marketingEvents.push({
          name: e.name,
          properties: e.properties,
          source: e.source,
          occurredAt: e.occurredAt,
        });
      }
      if (result.items.length === 0 || marketingEvents.length >= (result.total ?? 0))
        break;
      if (page === MAX_EVENT_PAGES) {
        c.notices.push({
          section: "marketingEvents",
          message: `Only the newest ${marketingEvents.length} events are included; the mailing service holds more.`,
        });
      }
    }
  } catch {
    c.notices.push({
      section: "marketingEmails",
      message:
        "The mailing service could not be reached, so email history is missing. Try again.",
    });
  }
  return { marketing, marketingEmails, marketingEvents, marketingConsent };
}

/** Where the contact came from: the school added them, they signed up, or they joined the newsletter. */
function signUpSource(account: Account, createdActivity: Row | undefined): string {
  const fromActivity = (createdActivity?.details as Record<string, unknown> | undefined)
    ?.source;
  if (typeof fromActivity === "string") return fromActivity;
  return account.learnerRegisteredAt ? "sign_up" : "newsletter";
}

/**
 * Collects everything held about one learner. `mail` is the learner's contact
 * in the mailing service, or null when there is none.
 */
export async function collectLearnerData(
  db: AppDb,
  input: { schoolId: string; account: Account; mail: LearnerMailSource | null },
  clock: Clock,
): Promise<ContactDataExport> {
  const { account } = input;
  if (account.schoolId !== input.schoolId) {
    throw new Error("learner_account_outside_school");
  }
  const c: Collector = { db, schoolId: input.schoolId, account, notices: [] };
  const membership = await membershipsSection(c);
  const purchases = await purchaseSections(c);
  const learning = await learningSections(c, membership);
  const community = await communitySections(c);
  const settings = await uploadsAndSettings(c);
  const accountData = await accountSections(c);
  const mailing = await mailingSections(c, input.mail);

  const created = accountData.activity.find(
    (a) => a.type === ActivityType.USER_CREATED,
  );
  const activityConsentHistory = accountData.activity
    .filter(
      (a) =>
        a.type === ActivityType.NEWSLETTER_SUBSCRIBED ||
        a.type === ActivityType.NEWSLETTER_UNSUBSCRIBED,
    )
    .map((a) => ({
      event:
        a.type === ActivityType.NEWSLETTER_SUBSCRIBED ? "subscribed" : "unsubscribed",
      at: a.at,
    }));

  const profile: Record<string, unknown> = {
    contactId: account.publicId,
    name: account.displayName,
    email: account.email,
    bio: account.bio,
    headline: account.headline,
    location: account.location,
    profileLinks: account.profileLinks ?? [],
    avatar: account.avatar ?? null,
    status: account.status,
    registered: Boolean(account.learnerRegisteredAt),
    registeredAt: iso(account.learnerRegisteredAt),
    createdAt: iso(account.createdAt),
    updatedAt: iso(account.updatedAt),
    lastActiveAt: iso(account.lastActiveAt),
    deletionRequestedAt: iso(account.deletionRequestedAt),
    signUpSource: signUpSource(account, created),
    marketing: mailing.marketing,
    consent: {
      marketingEmailsSubscribed: mailing.marketing.subscribed,
      history: mailing.marketingConsent ?? activityConsentHistory,
    },
  };

  const sections: ContactDataExport["sections"] = {
    memberships: membership.rows,
    orders: purchases.orders,
    orderItems: purchases.orderItems,
    payments: purchases.payments,
    invoices: purchases.invoices,
    subscriptions: purchases.subscriptions,
    refunds: purchases.refunds,
    checkoutSessions: purchases.checkoutSessions,
    freeTrials: purchases.freeTrials,
    lessonProgress: learning.lessonProgress,
    quizResults: learning.quizResults,
    scorm: learning.scorm,
    certificates: learning.certificates,
    downloads: learning.downloads,
    dripEmails: learning.dripEmails,
    communityPosts: community.communityPosts,
    communityComments: community.communityComments,
    communityReactions: community.communityReactions,
    communityPollVotes: community.communityPollVotes,
    communityReports: community.communityReports,
    communityPostSubscriptions: community.communityPostSubscriptions,
    savedPosts: community.savedPosts,
    communityPoints: community.communityPoints,
    communityChallenges: community.communityChallenges,
    communityMentions: community.communityMentions,
    spaceFollows: community.spaceFollows,
    spaceUnfollows: community.spaceUnfollows,
    feedVisits: community.feedVisits,
    communityProfiles: community.communityProfiles,
    eventRsvps: community.eventRsvps,
    communityModeration: community.communityModeration,
    directMessageConversations: community.directMessageConversations,
    directMessages: community.directMessages,
    memberBlocks: community.memberBlocks,
    notifications: settings.notifications,
    notificationPreferences: settings.notificationPreferences,
    notificationSettings: settings.notificationSettings,
    notificationDigest: settings.notificationDigest,
    uploads: settings.uploads,
    loginMethods: accountData.loginMethods,
    signInSessions: accountData.signInSessions,
    ssoIdentities: accountData.ssoIdentities,
    ssoSignInEvents: accountData.ssoSignInEvents,
    cookieConsents: accountData.cookieConsents,
    teamRole: accountData.teamRole,
    teamNotificationPreferences: accountData.teamNotificationPreferences,
    teamInvitations: accountData.teamInvitations,
    blogPosts: accountData.blogPosts,
    activity: accountData.activity,
    emails: accountData.emails,
    marketingEmails: mailing.marketingEmails,
    marketingEvents: mailing.marketingEvents,
    marketingConsent: mailing.marketingConsent ?? [],
  };
  return {
    schemaVersion: LEARNER_DATA_EXPORT_VERSION,
    exportedAt: clock.now().toISOString(),
    contactId: account.publicId,
    profile,
    sections,
    notices: c.notices,
  };
}

export { csvCell, toCsv };

const README = `This archive holds the personal data a school keeps about one learner.

- data.json is the complete export: the profile, every list, and notices about
  anything left out.
- Each other .csv file is one list from data.json, one row per item, for
  spreadsheets. Dates are ISO 8601 (UTC); amounts are in the currency's
  smallest unit (cents). Text that would start with = + - or @ has a leading
  apostrophe so a spreadsheet does not run it as a formula; data.json has the
  exact text.
- Empty lists have no file.
`;

/** `JSON.stringify(data, null, 2)`, one list row at a time. */
export function* exportJsonParts(data: ContactDataExport): Generator<string> {
  const indented = (value: unknown, spaces: number) =>
    JSON.stringify(value, null, 2).replaceAll("\n", `\n${" ".repeat(spaces)}`);
  const { sections, notices, ...head } = data;
  yield "{\n";
  for (const [key, value] of Object.entries(head)) {
    if (value !== undefined) yield `  ${JSON.stringify(key)}: ${indented(value, 2)},\n`;
  }
  yield '  "sections": {';
  let first = true;
  for (const [name, rows] of Object.entries(sections)) {
    yield `${first ? "" : ","}\n    ${JSON.stringify(name)}: [`;
    first = false;
    for (const [index, row] of rows.entries()) {
      yield `${index === 0 ? "" : ","}\n      ${indented(row, 6)}`;
    }
    yield rows.length > 0 ? "\n    ]" : "]";
  }
  yield `\n  },\n  "notices": ${indented(notices, 2)}\n}`;
}

/** The export as a zip: `data.json`, one CSV per non-empty list, and a README. */
export async function renderLearnerDataArchive(
  data: ContactDataExport,
): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {
    "data.json": await encodeText(exportJsonParts(data)),
    "README.txt": await encodeText([README]),
  };
  for (const [name, rows] of Object.entries(data.sections)) {
    if (rows.length > 0) files[`${name}.csv`] = await encodeText(csvLines(rows));
  }
  return zipFiles(files);
}

/** Exports made at once per process; more wait their turn. */
const MAX_CONCURRENT_EXPORTS = 2;
const withExportSlot = createTaskLimiter(MAX_CONCURRENT_EXPORTS);
/** One person's exports are made one after another, so they hold one slot. */
const exportsInTurn = createKeyedQueue();

type ExportOutcome =
  | { ok: true; value: ExportContactDataResult }
  | { ok: false; error: PlatformError };

/** Makes one account's export when its turn comes. */
function exportAccountData(
  ...args: Parameters<typeof buildAccountExport>
): Promise<ExportContactDataResult> {
  return exportsInTurn(args[1].account.id, () =>
    withExportSlot(() => buildAccountExport(...args)),
  );
}

/**
 * Collects one account's data, records who exported it and packs it in the
 * requested format. The audit event carries the opaque contact id and the
 * actor's id, nothing else about the learner.
 */
async function buildAccountExport(
  db: AppDb,
  input: {
    schoolId: string;
    account: Account;
    actorId: string;
    requestId: string;
  },
  body: { format: "json" | "zip" },
  clock: Clock,
  options: { config: SendLitConfig; mail?: LearnerMailSource | null },
): Promise<ExportContactDataResult> {
  const { schoolId, account } = input;
  const mail =
    options.mail !== undefined
      ? options.mail
      : await sendLitMailSource(db, { schoolId, account }, options.config);
  const data = await collectLearnerData(db, { schoolId, account, mail }, clock);

  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId,
    actorId: input.actorId,
    action: "contact.data_exported",
    resourceType: "contact",
    resourceId: account.publicId,
    requestId: input.requestId,
    createdAt: clock.now(),
  });

  const stamp = clock.now().toISOString().slice(0, 10);
  const base = `learner-data-${account.publicId}-${stamp}`;
  if (body.format === "zip") {
    return {
      format: "zip",
      fileName: `${base}.zip`,
      contentType: "application/zip",
      contentBase64: Buffer.from(await renderLearnerDataArchive(data)).toString("base64"),
    };
  }
  return {
    format: "json",
    fileName: `${base}.json`,
    contentType: "application/json",
    data,
  };
}

/**
 * The admin export of one contact: finds them in this school only, collects
 * their data and records who exported whose data.
 */
export async function exportContactData(
  db: AppDb,
  ctx: { schoolId?: string | null; principalId: string; requestId: string },
  contactId: string,
  body: { format: "json" | "zip" },
  clock: Clock,
  options: { config: SendLitConfig; mail?: LearnerMailSource | null },
): Promise<ExportOutcome> {
  const schoolId = ctx.schoolId;
  if (!schoolId) return { ok: false, error: createPlatformError("tenant_forbidden") };
  const [account] = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${contactId} OR ${schema.schoolAccounts.id}::text = ${contactId})`,
        sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
      ),
    )
    .limit(1);
  if (!account) return { ok: false, error: createPlatformError("not_found") };
  return {
    ok: true,
    value: await exportAccountData(
      db,
      { schoolId, account, actorId: ctx.principalId, requestId: ctx.requestId },
      body,
      clock,
      options,
    ),
  };
}

/** How often a learner may download their own data. */
export const LEARNER_SELF_EXPORT_RATE_LIMIT = {
  windowMs: 60 * 60 * 1000,
  limit: 5,
} as const;

/**
 * A signed-in learner's download of their own data: the same export the
 * school's team gets, for the session's own account only. The audit log names
 * the learner as the actor, and a few downloads an hour are allowed, since
 * each one reads every list and asks the mailing service.
 */
export async function exportOwnLearnerData(
  db: AppDb,
  session: { schoolId: string; account: Account; requestId: string },
  body: { format: "json" | "zip" },
  clock: Clock,
  options: { config: SendLitConfig; mail?: LearnerMailSource | null },
): Promise<ExportOutcome> {
  const limited = await assertRateLimit(
    db,
    {
      schoolId: session.schoolId,
      userId: session.account.id,
      scope: "learner_data",
      action: "export",
      subjectId: session.account.id,
      ...LEARNER_SELF_EXPORT_RATE_LIMIT,
    },
    clock,
  );
  if (!limited.ok) return limited;
  return {
    ok: true,
    value: await exportAccountData(
      db,
      {
        schoolId: session.schoolId,
        account: session.account,
        actorId: session.account.publicId,
        requestId: session.requestId,
      },
      body,
      clock,
      options,
    ),
  };
}
