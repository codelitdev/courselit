import { type Clock, uuidv7 } from "@codelitdev/platform";
import { formatMoney } from "@courselit/api-contract/money";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lte,
  ne,
  notExists,
  notInArray,
  sql,
} from "drizzle-orm";
import {
  type CheckoutItemLine,
  type CheckoutRef,
  checkoutItemLines,
} from "./checkout-add-on.js";
import * as schema from "./db/schema/index.js";
import { schoolSiteUrl } from "./membership-events.js";
import { createAdminNotification } from "./notifications.js";
import { type CourseLitPermission, parsePermissions } from "./permissions.js";
import {
  emailTimeZone,
  type NotificationEmailContent,
  queueSchoolEmail,
  renderSchoolEmail,
} from "./school-emails.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

/** Staff notification type for a new product purchase or paid community join. */
export const NEW_SALE_NOTIFICATION_TYPE = "new_sale";

/** Staff notification type for a free product enrolment. Free community joins
 * notify as `community_joined`. */
export const NEW_ENROLMENT_NOTIFICATION_TYPE = "new_enrolment";

/** One-time celebrations of a school's first paid sale and first learner. They
 * are not preferences: each fires once per school, ever. */
export const FIRST_SALE_NOTIFICATION_TYPE = "first_sale";
export const FIRST_LEARNER_NOTIFICATION_TYPE = "first_learner";

/** Staff sale alerts use one fixed locale, like the English admin app. Receipts
 * use the school's learner language. */
export function formatAmount(amountMinor: number, currency: string): string {
  return formatMoney(amountMinor, currency, { locale: "en-US" });
}

type InstallmentPayment = { number: number; count: number };

/** "Payment 1 of 3" for an installment plan, given the payments made so far. */
export function installmentPayment(
  plan: { kind: string; installmentCount: number | null },
  paymentsMade: number,
): InstallmentPayment | null {
  if (plan.kind !== "installment" || !plan.installmentCount) return null;
  if (paymentsMade < 1 || paymentsMade > plan.installmentCount) return null;
  return { number: paymentsMade, count: plan.installmentCount };
}

/** The amount in a staff sale alert: "$7.00 (payment 1 of 3)" for installments. */
export function alertAmount(
  purchase: Pick<Purchase, "amountMinor" | "currency"> &
    Partial<Pick<Purchase, "installment">>,
): string {
  const amount = formatAmount(purchase.amountMinor, purchase.currency);
  return purchase.installment
    ? `${amount} (payment ${purchase.installment.number} of ${purchase.installment.count})`
    : amount;
}

type Purchase = {
  schoolId: string;
  schoolName: string;
  /** The school's learner language, for the receipt. */
  schoolLocale: string;
  /** The zone the dates in its emails are in. */
  schoolTimeZone: string;
  /** Null once the buyer has been erased; there is no receipt to send then. */
  schoolAccountId: string | null;
  orderId: string;
  paymentPublicId: string;
  /** The learner membership the purchase is for, if it still exists. */
  membership: { id: string; createdAt: Date; welcomeEmailSentAt?: Date | null } | null;
  amountMinor: number;
  currency: string;
  occurredAt: Date;
  /** Later installments and subscription renewals of the same checkout. */
  renewal: boolean;
  /** Which payment of an installment plan this is; null for other plans. */
  installment: InstallmentPayment | null;
  /** The first payment after a free trial: a receipt, not a welcome. */
  trialConversion: boolean;
  membershipActive: boolean;
  /** A paid join to a community that approves its members, still waiting. */
  awaitingApproval: boolean;
  resourceType: "product" | "community";
  resourceId: string;
  /** A product's kind: a download is got, not enrolled in. */
  productKind?: "course" | "download";
  title: string;
  planName: string;
  /** The plan's own line and the add-on the learner ticked, if they did. */
  lines: { main: CheckoutItemLine; addOn: CheckoutItemLine | null };
  /** What a community plan includes: every product, or these. */
  included?: "all" | string[];
  /** Products the member's previous plan gave them and this one doesn't. */
  endedProducts?: string[];
};

/**
 * Titles of the products a plan change took away, leaving out any the learner
 * can still open because they also got it another way.
 */
async function endedProductTitles(
  tx: AppDb,
  purchase: Pick<Purchase, "schoolId" | "schoolAccountId">,
  productIds: string[],
): Promise<string[]> {
  if (productIds.length === 0 || !purchase.schoolAccountId) return [];
  const rows = await tx
    .select({ title: schema.products.title })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, purchase.schoolId),
        inArray(schema.products.publicId, productIds),
        notExists(
          tx
            .select({ id: schema.learnerMemberships.id })
            .from(schema.learnerMemberships)
            .where(
              and(
                eq(schema.learnerMemberships.schoolId, purchase.schoolId),
                eq(schema.learnerMemberships.schoolAccountId, purchase.schoolAccountId),
                eq(schema.learnerMemberships.entityType, "product"),
                eq(schema.learnerMemberships.entityId, schema.products.publicId),
                eq(schema.learnerMemberships.status, "active"),
              ),
            ),
        ),
      ),
    )
    .orderBy(schema.products.title);
  return rows.map((row) => row.title);
}

/** Titles of the published products a community plan includes, in its order. */
async function planIncludes(
  tx: AppDb,
  plan: typeof schema.storefrontPlans.$inferSelect,
): Promise<"all" | string[]> {
  if (plan.includesAllProducts) return "all";
  if (plan.includedProducts.length === 0) return [];
  const rows = await tx
    .select({ id: schema.products.publicId, title: schema.products.title })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, plan.schoolId),
        eq(schema.products.status, "published"),
        inArray(schema.products.publicId, plan.includedProducts),
      ),
    );
  const titles = new Map(rows.map((row) => [row.id, row.title]));
  return [...new Set(plan.includedProducts)].flatMap((id) => titles.get(id) ?? []);
}

async function purchaseLines(
  tx: AppDb,
  ref: CheckoutRef,
  fallback: { title: string; planName: string; amountMinor: number },
): Promise<Purchase["lines"]> {
  const lines = await checkoutItemLines(tx, ref);
  return {
    main: lines.find((line) => line.kind === "main") ?? {
      kind: "main",
      title: fallback.title,
      planName: fallback.planName,
      amountMinor: fallback.amountMinor,
      discountAmountMinor: 0,
    },
    addOn: lines.find((line) => line.kind === "add_on") ?? null,
  };
}

/** Claims the payment so its receipt and sale alert go out exactly once, no
 * matter how often the provider redelivers the webhook. */
/** What the staff alerts for a first purchase or enrolment need to know. */
type AlertedPurchase = Pick<
  Purchase,
  | "schoolId"
  | "schoolAccountId"
  | "paymentPublicId"
  | "membership"
  | "amountMinor"
  | "currency"
  | "occurredAt"
  | "awaitingApproval"
  | "resourceType"
  | "resourceId"
  | "productKind"
  | "title"
  | "planName"
> & { lines?: Purchase["lines"]; endedProducts?: string[] };

export async function claimPayment(
  tx: AppDb,
  schoolId: string,
  paymentPublicId: string,
  clock: Clock,
): Promise<boolean> {
  const claimed = await tx
    .insert(schema.paymentNotifications)
    .values({
      id: uuidv7(clock),
      schoolId,
      paymentPublicId,
      createdAt: clock.now(),
    })
    .onConflictDoNothing({ target: schema.paymentNotifications.paymentPublicId })
    .returning({ id: schema.paymentNotifications.id });
  return claimed.length > 0;
}

/** Whether the checkout's subscription converted from a free trial. */
async function subscriptionConverted(
  tx: AppDb,
  resourceType: "product" | "community",
  attemptId: string,
): Promise<boolean> {
  const table =
    resourceType === "product"
      ? schema.storefrontSubscriptions
      : schema.communitySubscriptions;
  const [row] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.checkoutId, attemptId), isNotNull(table.trialConvertedAt)))
    .limit(1);
  return Boolean(row);
}

async function claimProductPayment(
  tx: AppDb,
  providerPaymentId: string,
  clock: Clock,
): Promise<Purchase | null> {
  const [payment] = await tx
    .select()
    .from(schema.storefrontPayments)
    .where(
      and(
        eq(schema.storefrontPayments.providerPaymentId, providerPaymentId),
        eq(schema.storefrontPayments.status, "succeeded"),
      ),
    )
    .limit(1);
  if (!payment) return null;
  const [row] = await tx
    .select({
      attempt: schema.storefrontCheckoutAttempts,
      product: schema.products,
      plan: schema.storefrontPlans,
      school: schema.schools,
      membership: schema.learnerMemberships,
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
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.storefrontCheckoutAttempts.schoolId),
    )
    .leftJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.storefrontCheckoutAttempts.membershipId),
    )
    .where(eq(schema.storefrontCheckoutAttempts.id, payment.checkoutId))
    .limit(1);
  if (!row) return null;
  if (!(await claimPayment(tx, row.school.id, payment.publicId, clock))) return null;
  const [payments] = await tx
    .select({
      total: count(),
      succeeded: sql<number>`count(*) filter (where ${schema.storefrontPayments.status} = 'succeeded')`,
    })
    .from(schema.storefrontPayments)
    .where(eq(schema.storefrontPayments.checkoutId, payment.checkoutId));
  return {
    schoolId: row.school.id,
    schoolName: row.school.name,
    schoolLocale: row.school.locale,
    schoolTimeZone: emailTimeZone(row.school.timeZone),
    schoolAccountId: row.attempt.schoolAccountId,
    orderId: row.attempt.publicId,
    paymentPublicId: payment.publicId,
    membership: row.membership,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    occurredAt: payment.occurredAt,
    renewal: Number(payments?.total ?? 1) > 1,
    installment: installmentPayment(row.plan, Number(payments?.succeeded ?? 1)),
    trialConversion:
      Number(payments?.total ?? 1) <= 1 &&
      (row.attempt.trialDays !== null ||
        (await subscriptionConverted(tx, "product", row.attempt.id))),
    membershipActive: row.membership?.status === "active",
    awaitingApproval: false,
    resourceType: "product",
    resourceId: row.product.publicId,
    productKind: row.product.kind,
    title: row.product.title,
    planName: row.plan.name,
    lines: await purchaseLines(
      tx,
      { checkout: "storefront", attemptId: row.attempt.id },
      { title: row.product.title, planName: row.plan.name, amountMinor: payment.amountMinor },
    ),
  };
}

async function claimCommunityPayment(
  tx: AppDb,
  providerPaymentId: string,
  clock: Clock,
): Promise<Purchase | null> {
  const [payment] = await tx
    .select()
    .from(schema.communityPayments)
    .where(
      and(
        eq(schema.communityPayments.providerPaymentId, providerPaymentId),
        eq(schema.communityPayments.status, "succeeded"),
      ),
    )
    .limit(1);
  if (!payment) return null;
  const [row] = await tx
    .select({
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
      school: schema.schools,
      membership: schema.learnerMemberships,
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
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.communityCheckoutAttempts.schoolId),
    )
    .leftJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.communityCheckoutAttempts.membershipId),
    )
    .where(eq(schema.communityCheckoutAttempts.id, payment.checkoutId))
    .limit(1);
  if (!row) return null;
  if (!(await claimPayment(tx, row.school.id, payment.publicId, clock))) return null;
  const [payments] = await tx
    .select({
      total: count(),
      succeeded: sql<number>`count(*) filter (where ${schema.communityPayments.status} = 'succeeded')`,
    })
    .from(schema.communityPayments)
    .where(eq(schema.communityPayments.checkoutId, payment.checkoutId));
  return {
    schoolId: row.school.id,
    schoolName: row.school.name,
    schoolLocale: row.school.locale,
    schoolTimeZone: emailTimeZone(row.school.timeZone),
    schoolAccountId: row.attempt.schoolAccountId,
    orderId: row.attempt.publicId,
    paymentPublicId: payment.publicId,
    membership: row.membership,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    occurredAt: payment.occurredAt,
    renewal: Number(payments?.total ?? 1) > 1,
    installment: installmentPayment(row.plan, Number(payments?.succeeded ?? 1)),
    trialConversion:
      Number(payments?.total ?? 1) <= 1 &&
      (row.attempt.trialDays !== null ||
        (await subscriptionConverted(tx, "community", row.attempt.id))),
    membershipActive: row.membership?.status === "active",
    awaitingApproval: row.membership?.status === "pending",
    resourceType: "community",
    resourceId: row.community.publicId,
    title: row.community.name,
    planName: row.plan.name,
    lines: await purchaseLines(
      tx,
      { checkout: "community", attemptId: row.attempt.id },
      { title: row.community.name, planName: row.plan.name, amountMinor: payment.amountMinor },
    ),
    included: await planIncludes(tx, row.plan),
  };
}

/**
 * A free community join whose welcome email went out with it: that email is
 * the learner's confirmation, so a "You're in" receipt would only repeat it
 * (#1117). A rejoin, which isn't welcomed again, still gets the receipt.
 */
export function welcomedByThisJoin(
  purchase: Pick<Purchase, "resourceType" | "amountMinor" | "occurredAt" | "membership">,
): boolean {
  const welcomedAt = purchase.membership?.welcomeEmailSentAt;
  return (
    purchase.resourceType === "community" &&
    purchase.amountMinor === 0 &&
    !!welcomedAt &&
    welcomedAt.getTime() >= purchase.occurredAt.getTime()
  );
}

async function queuePurchaseReceipt(tx: AppDb, purchase: Purchase, clock: Clock) {
  if (!purchase.schoolAccountId) return;
  const [account] = await tx
    .select({
      email: schema.schoolAccounts.email,
      status: schema.schoolAccounts.status,
    })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, purchase.schoolAccountId))
    .limit(1);
  if (!account || account.status === "deletion_pending") return;
  const origin = await schoolSiteUrl(tx, purchase.schoolId);
  if (!origin) return;

  const { locale, t, format } = createLearnerTranslator(purchase.schoolLocale);
  const free = purchase.amountMinor === 0;
  const amount = free
    ? t("emails.receipt.free")
    : formatMoney(purchase.amountMinor, purchase.currency, { locale });
  const item = purchase.title;
  // An add-on comes with the first payment only; renewals list the plan.
  const addOn = purchase.renewal ? null : purchase.lines.addOn;
  const lineAmount = (line: CheckoutItemLine) =>
    formatMoney(line.amountMinor - line.discountAmountMinor, purchase.currency, { locale });
  const included = purchase.renewal ? [] : (purchase.included ?? []);
  const details = [
    ...(addOn
      ? [purchase.lines.main, addOn].map((line) =>
          t("emails.receipt.itemWithAmount", {
            item: line.title,
            plan: line.planName,
            amount: lineAmount(line),
          }),
        )
      : [t("emails.receipt.item", { item, plan: purchase.planName })]),
    ...(included === "all"
      ? [t("checkout.everyProductIncluded")]
      : included.length
        ? [t("emails.receipt.included", { items: format.list(included) })]
        : []),
    ...(purchase.endedProducts?.length
      ? [
          t("emails.receipt.noLongerIncluded", {
            items: format.list(purchase.endedProducts),
          }),
        ]
      : []),
    t("emails.receipt.amount", { amount }),
    ...(purchase.installment
      ? [t("emails.receipt.installment", purchase.installment)]
      : []),
    t("emails.receipt.date", {
      date: format.dateTime(purchase.occurredAt, {
        dateStyle: "long",
        timeZone: purchase.schoolTimeZone,
      }),
    }),
    t("emails.receipt.orderNumber", { order: purchase.orderId }),
  ];
  const purchasesUrl = `${origin}/dashboard/account/purchases`;
  const resourceUrl =
    purchase.resourceType === "product"
      ? `${origin}/dashboard/courses/${encodeURIComponent(purchase.resourceId)}`
      : `${origin}/dashboard`;
  const rendered =
    purchase.renewal || purchase.trialConversion
      ? renderSchoolEmail({
          schoolName: purchase.schoolName,
          lang: locale,
          paragraphs: [
            purchase.renewal
              ? t("emails.receipt.renewalBody", { item })
              : t("emails.receipt.trialConvertedBody", { item }),
            ...details,
          ],
          button: { label: t("emails.receipt.viewPurchases"), url: purchasesUrl },
        })
      : purchase.awaitingApproval
        ? renderSchoolEmail({
            schoolName: purchase.schoolName,
            lang: locale,
            paragraphs: [
              t("emails.receipt.awaitingApprovalBody", {
                item,
                school: purchase.schoolName,
              }),
              ...details,
            ],
            button: { label: t("emails.receipt.viewPurchases"), url: purchasesUrl },
          })
        : renderSchoolEmail({
            schoolName: purchase.schoolName,
            lang: locale,
            paragraphs: [
              free
                ? t("emails.receipt.freeBody", { item })
                : addOn
                  ? t("emails.receipt.paidBodyWithAddOn", {
                      item,
                      addOn: addOn.title,
                      school: purchase.schoolName,
                    })
                  : t("emails.receipt.paidBody", { item, school: purchase.schoolName }),
              ...details,
            ],
            button: {
              label:
                purchase.resourceType === "product"
                  ? t("emails.receipt.openItem", { item })
                  : t("emails.receipt.goToCommunity"),
              url: resourceUrl,
            },
            footer: {
              text: t("emails.receipt.footer"),
              link: { label: t("emails.receipt.viewPurchases"), url: purchasesUrl },
            },
          });
  await queueSchoolEmail(
    tx,
    purchase.schoolId,
    {
      to: account.email,
      subject: purchase.renewal
        ? t("emails.receipt.subjectRenewal", { item })
        : purchase.trialConversion
          ? t("emails.receipt.subjectPaid", { item })
          : free
            ? t("emails.receipt.subjectFree", { item })
            : addOn
              ? t("emails.receipt.subjectPaidWithAddOn", { item, addOn: addOn.title })
              : t("emails.receipt.subjectPaid", { item }),
      ...rendered,
      idempotencyKey: `receipt:${purchase.paymentPublicId}`,
      aboutCharge: !free,
    },
    clock,
  );
}

/** The owner and every team member who can manage the kind of thing sold. */
export async function staffAlertRecipients(
  tx: AppDb,
  schoolId: string,
  resourceType: "product" | "community",
): Promise<string[]> {
  return staffWithPermission(
    tx,
    schoolId,
    resourceType === "product" ? "products:write" : "communities:write",
  );
}

/** The school's owners and the team members holding `permission`. */
export async function staffWithPermission(
  tx: AppDb,
  schoolId: string,
  permission: CourseLitPermission,
): Promise<string[]> {
  const members = await tx
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, schoolId));
  return members
    .filter(
      (member) =>
        member.isOwner || parsePermissions(member.permissions).has(permission),
    )
    .map((member) => member.schoolAccountId);
}

/** How staff alerts name a learner: their name, else their email. */
export async function learnerAlertName(
  tx: AppDb,
  schoolAccountId: string | null,
): Promise<string> {
  const [buyer] = schoolAccountId
    ? await tx
        .select({
          displayName: schema.schoolAccounts.displayName,
          email: schema.schoolAccounts.email,
        })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.id, schoolAccountId))
        .limit(1)
    : [];
  return buyer?.displayName?.trim() || buyer?.email || "A learner";
}

/** Where staff see who bought or joined. */
function customersHref(purchase: Pick<Purchase, "resourceType" | "resourceId">): string {
  return purchase.resourceType === "product"
    ? `/products/${encodeURIComponent(purchase.resourceId)}/customers`
    : "/community/memberships";
}

export async function alertStaff(
  tx: AppDb,
  purchase: Pick<AlertedPurchase, "schoolId" | "resourceType" | "resourceId">,
  alert: Omit<Parameters<typeof createAdminNotification>[2], "href">,
  clock: Clock,
) {
  for (const schoolAccountId of await staffAlertRecipients(
    tx,
    purchase.schoolId,
    purchase.resourceType,
  )) {
    await createAdminNotification(
      tx,
      { schoolId: purchase.schoolId, schoolAccountId },
      { ...alert, href: customersHref(purchase) },
      clock,
    );
  }
}

/** The staff alert for a free product enrolment. */
export function enrolmentAlertText(
  purchase: Pick<Purchase, "title" | "planName" | "productKind">,
  who: string,
): { title: string; body: string } {
  const download = purchase.productKind === "download";
  const verb = download ? "got" : "enrolled in";
  return {
    title: `${download ? "New download" : "New enrollment"}: ${purchase.title}`,
    // A plan already called "Free" would read "(Free) for free".
    body: /\bfree\b/i.test(purchase.planName)
      ? `${who} ${verb} ${purchase.title} for free.`
      : `${who} ${verb} ${purchase.title} (${purchase.planName}) for free.`,
  };
}

/**
 * The one-time celebration of a school's first paid sale or first learner,
 * with what to do next. The app shows the body; the email lists the steps
 * with links.
 */
export function milestoneAlertText(
  milestone: "first_sale" | "first_learner",
  purchase: Pick<
    Purchase,
    "resourceType" | "resourceId" | "productKind" | "title" | "planName"
  > & {
    lines?: Purchase["lines"];
  },
  who: string,
  amount: string,
): {
  title: string;
  body: string;
  email: NotificationEmailContent;
} {
  const community = purchase.resourceType === "community";
  // A download is got once, not taken like a course: no "enrolled in" or
  // "once they've settled in".
  const download = !community && purchase.productKind === "download";
  const addOn = purchase.lines?.addOn;
  const intro =
    milestone === "first_sale"
      ? `Congratulations on your first sale! ${who} ${
          community ? "joined" : "bought"
        } ${purchase.title} (${purchase.planName})${
          addOn ? ` and added ${addOn.title}, for ${amount} in total.` : ` for ${amount}.`
        }`
      : `Congratulations on your first ${community ? "member" : "learner"}! ${who} ${
          community ? "joined" : download ? "got" : "enrolled in"
        } ${purchase.title} (${purchase.planName}).`;
  const askForTestimonial = download
    ? `ask ${who} for a testimonial once they've had a chance to use it`
    : `ask ${who} for a testimonial once they've settled in`;
  const steps = [
    {
      text: `${askForTestimonial[0].toUpperCase()}${askForTestimonial.slice(1)}. A few kind words from a real ${
        community ? "member" : "customer"
      } help the next person decide.`,
      link: {
        label: community ? "See your members" : "See your customers",
        href: customersHref(purchase),
      },
    },
    {
      text: "Set up a welcome sequence, so everyone who joins after them hears from you right away.",
      link: { label: "Create a sequence", href: "/marketing/sequences" },
    },
  ];
  return {
    title:
      milestone === "first_sale"
        ? `Your first sale: ${purchase.title}`
        : `Your first ${community ? "member" : "learner"}: ${purchase.title}`,
    body: `${intro} Next: ${askForTestimonial}, and set up a welcome sequence for everyone who joins after them.`,
    email: { paragraphs: [intro, "Here's what to do next:"], steps },
  };
}

/** Claims a one-time school milestone. The unique payment key makes the claim
 * atomic, so concurrent purchases can't both celebrate. */
function claimMilestone(
  tx: AppDb,
  schoolId: string,
  milestone: "first_sale" | "first_learner",
  clock: Clock,
): Promise<boolean> {
  return claimPayment(tx, schoolId, `milestone:${milestone}:${schoolId}`, clock);
}

/**
 * Whether this payment is the school's first paid sale: no earlier paid
 * product or community payment (refunded or disputed ones count; they were
 * still sales). Schools that sold before milestones existed never celebrate.
 * Two sales in the same instant both count as earlier, so neither celebrates
 * rather than both.
 */
async function isFirstPaidSale(tx: AppDb, purchase: AlertedPurchase): Promise<boolean> {
  const before = <
    T extends typeof schema.storefrontPayments | typeof schema.communityPayments,
  >(
    payments: T,
  ) =>
    and(
      gt(payments.amountMinor, 0),
      ne(payments.status, "failed"),
      ne(payments.publicId, purchase.paymentPublicId),
      lte(payments.occurredAt, purchase.occurredAt),
    );
  const [product] = await tx
    .select({ id: schema.storefrontPayments.id })
    .from(schema.storefrontPayments)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(schema.storefrontCheckoutAttempts.id, schema.storefrontPayments.checkoutId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, purchase.schoolId),
        before(schema.storefrontPayments),
      ),
    )
    .limit(1);
  if (product) return false;
  const [community] = await tx
    .select({ id: schema.communityPayments.id })
    .from(schema.communityPayments)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, purchase.schoolId),
        before(schema.communityPayments),
      ),
    )
    .limit(1);
  return !community;
}

/**
 * Whether this free enrolment or join brought the school its first learner: no
 * learner membership of any product or community started before it, other
 * than requests still waiting or turned down, and other than the team's own.
 * Access granted by staff counts.
 */
async function isFirstLearner(tx: AppDb, purchase: AlertedPurchase): Promise<boolean> {
  const membership = purchase.membership;
  if (!membership) return false;
  const [earlier] = await tx
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, purchase.schoolId),
        ne(schema.learnerMemberships.id, membership.id),
        notInArray(schema.learnerMemberships.status, ["pending", "rejected"]),
        lte(schema.learnerMemberships.createdAt, membership.createdAt),
        // The team's own community seats aren't learners.
        notExists(
          tx
            .select({ id: schema.memberships.id })
            .from(schema.memberships)
            .where(
              and(
                eq(schema.memberships.schoolId, purchase.schoolId),
                eq(schema.memberships.schoolAccountId, schema.learnerMemberships.schoolAccountId),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return !earlier;
}

/**
 * Tells the team about a first purchase. The school's first paid sale and its
 * first (free) learner are celebrated once, with next steps, in place of the
 * usual alert; a paid join request still gets its request alert too, since
 * staff have to act on it. Other paid purchases get the sale alert, free
 * product enrolments the enrolment alert. Free community joins are announced
 * by the join itself (`community_joined`).
 */
async function createPurchaseAlerts(
  tx: AppDb,
  purchase: AlertedPurchase,
  clock: Clock,
) {
  const who = await learnerAlertName(tx, purchase.schoolAccountId);
  const amount = alertAmount(purchase);
  const paid = purchase.amountMinor > 0;
  const milestone = paid ? "first_sale" : "first_learner";
  const firstTime =
    (paid ? await isFirstPaidSale(tx, purchase) : await isFirstLearner(tx, purchase)) &&
    (await claimMilestone(tx, purchase.schoolId, milestone, clock));
  if (firstTime) {
    await alertStaff(
      tx,
      purchase,
      {
        type: paid ? FIRST_SALE_NOTIFICATION_TYPE : FIRST_LEARNER_NOTIFICATION_TYPE,
        ...milestoneAlertText(milestone, purchase, who, amount),
      },
      clock,
    );
    if (!purchase.awaitingApproval) return;
  }
  if (paid) {
    await alertStaff(
      tx,
      purchase,
      { type: NEW_SALE_NOTIFICATION_TYPE, ...saleAlertText(purchase, who, amount) },
      clock,
    );
  } else if (purchase.resourceType === "product") {
    await alertStaff(
      tx,
      purchase,
      { type: NEW_ENROLMENT_NOTIFICATION_TYPE, ...enrolmentAlertText(purchase, who) },
      clock,
    );
  }
}

/**
 * The staff alert for a first payment. A paid join to a community that
 * approves its members is a request, not a new member, until staff act on it.
 */
export function saleAlertText(
  purchase: Pick<Purchase, "resourceType" | "title" | "planName" | "awaitingApproval"> & {
    lines?: Purchase["lines"];
    endedProducts?: string[];
  },
  who: string,
  amount: string,
): { title: string; body: string } {
  const addOn = purchase.lines?.addOn;
  if (purchase.resourceType === "product") {
    return {
      title: `New sale: ${purchase.title}`,
      body: addOn
        ? `${who} bought ${purchase.title} (${purchase.planName}) and added ${addOn.title}, for ${amount} in total.`
        : `${who} bought ${purchase.title} (${purchase.planName}) for ${amount}.`,
    };
  }
  if (purchase.awaitingApproval) {
    return {
      title: `New paid join request: ${purchase.title}`,
      body: `${who} paid ${amount} for the ${purchase.planName} plan and is waiting for your approval to join ${purchase.title}. Rejecting the request refunds the payment.`,
    };
  }
  const joined = addOn
    ? `${who} joined ${purchase.title} on the ${purchase.planName} plan and added ${addOn.title}, for ${amount} in total.`
    : `${who} joined ${purchase.title} on the ${purchase.planName} plan for ${amount}.`;
  return {
    title: `New paid member: ${purchase.title}`,
    body: purchase.endedProducts?.length
      ? `${joined} This plan doesn't include ${new Intl.ListFormat("en-US").format(purchase.endedProducts)}, so they lost access.`
      : joined,
  };
}

/** Staff notification type for checkouts the payment provider refused. */
export const CHECKOUT_REFUSED_NOTIFICATION_TYPE = "checkout_refused";

const PROVIDER_LABELS: Record<string, string> = {
  stripe: "Stripe",
  razorpay: "Razorpay",
};

/**
 * Tells the owner and everyone who manages payments that the payment
 * provider refused to start a learner's checkout, usually because the saved
 * keys are wrong or were revoked. At most one alert an hour per school,
 * however many learners try in that time.
 */
export async function notifyCheckoutRefused(
  db: AppDb,
  input: { schoolId: string; provider: string; title: string },
  clock: Clock,
) {
  const [recent] = await db
    .select({ id: schema.notifications.id })
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolId, input.schoolId),
        eq(schema.notifications.type, CHECKOUT_REFUSED_NOTIFICATION_TYPE),
        gt(schema.notifications.createdAt, new Date(clock.now().getTime() - 60 * 60 * 1000)),
      ),
    )
    .limit(1);
  if (recent) return;
  const members = await db
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, input.schoolId));
  const provider = PROVIDER_LABELS[input.provider] ?? input.provider;
  for (const member of members) {
    if (!member.isOwner && !parsePermissions(member.permissions).has("commerce:manage")) {
      continue;
    }
    await createAdminNotification(
      db,
      { schoolId: input.schoolId, schoolAccountId: member.schoolAccountId },
      {
        type: CHECKOUT_REFUSED_NOTIFICATION_TYPE,
        title: `${provider} refused a checkout`,
        body: `A learner couldn't pay for ${input.title} because ${provider} refused to start the checkout. Check your ${provider} keys in the payment settings.`,
        href: "/settings/payment",
      },
      clock,
    );
  }
}

/**
 * Staff notification type for a member's previous community subscription
 * that the payment provider wouldn't cancel after they moved to another plan.
 */
export const PLAN_CHANGE_CANCEL_FAILED_NOTIFICATION_TYPE = "plan_change_cancel_failed";

/**
 * Tells the owner and everyone who manages payments that a member moved to
 * another community plan but their previous subscription or installment plan
 * couldn't be cancelled at the payment provider, so they cancel it by hand
 * and the member isn't charged twice.
 */
export async function notifyPlanChangeCancelFailed(
  db: AppDb,
  input: {
    schoolId: string;
    provider: string;
    communityName: string;
    planName: string;
    member: string;
    providerSubscriptionId: string;
  },
  clock: Clock,
) {
  const members = await db
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, input.schoolId));
  const provider = PROVIDER_LABELS[input.provider] ?? input.provider;
  for (const member of members) {
    if (!member.isOwner && !parsePermissions(member.permissions).has("commerce:manage")) {
      continue;
    }
    await createAdminNotification(
      db,
      { schoolId: input.schoolId, schoolAccountId: member.schoolAccountId },
      {
        type: PLAN_CHANGE_CANCEL_FAILED_NOTIFICATION_TYPE,
        title: `Cancel a previous subscription in ${provider}`,
        body: `${input.member} moved to the ${input.planName} plan in ${input.communityName}, but ${provider} didn't cancel their previous subscription (${input.providerSubscriptionId}). Cancel it in your ${provider} dashboard so they aren't charged twice.`,
        href: "/community/memberships",
      },
      clock,
    );
  }
}

/**
 * Sends the learner's receipt and alerts the team about a sale, once per
 * payment. Call it after the payment's transaction has committed. First
 * purchases get a confirmation with a link to the item and alert the team
 * (see createPurchaseAlerts); later installments and renewals get a short
 * "payment received" receipt and no alert.
 * The first payment after a free trial gets the plain receipt and a
 * "converted from trial" sale alert: the trial start already welcomed the
 * learner and announced the member (see notifyTrialStarted).
 * Free community joins awaiting approval get nothing here: the learner hears
 * back when they are let in. Paid ones get a receipt saying the request is
 * waiting for approval, and the team a join-request alert.
 *
 * Delivery problems never fail the caller; the payment is already recorded.
 */
export async function notifyPaymentSucceeded(
  db: AppDb,
  input: {
    resourceType: "product" | "community";
    providerPaymentId: string;
    /** Products a move to another community plan ended, by public id. */
    endedProductIds?: string[];
  },
  clock: Clock,
): Promise<void> {
  try {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      const purchase =
        input.resourceType === "product"
          ? await claimProductPayment(tx, input.providerPaymentId, clock)
          : await claimCommunityPayment(tx, input.providerPaymentId, clock);
      if (!purchase) return;
      if (purchase.amountMinor === 0 && !purchase.membershipActive) return;
      purchase.endedProducts = await endedProductTitles(
        tx,
        purchase,
        input.endedProductIds ?? [],
      );
      if (!welcomedByThisJoin(purchase)) await queuePurchaseReceipt(tx, purchase, clock);
      if (purchase.trialConversion) await createConversionAlert(tx, purchase, clock);
      else if (!purchase.renewal) await createPurchaseAlerts(tx, purchase, clock);
    });
  } catch (error) {
    console.error("[CourseLit] Purchase notification failed", {
      resourceType: input.resourceType,
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "commerce.purchase_notification");
  }
}

/**
 * Alerts the team about a free product enrolment that didn't go through a
 * checkout, such as a lead-magnet signup: the school's first learner is
 * celebrated, anyone else is a new enrolment, as for a free checkout. Call it
 * after the new membership has committed, and only for a membership that
 * didn't exist before. Delivery problems never fail the caller.
 */
export async function notifyFreeEnrolment(
  db: AppDb,
  input: { schoolId: string; membershipPublicId: string },
  clock: Clock,
): Promise<void> {
  try {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      const [row] = await tx
        .select({
          membership: schema.learnerMemberships,
          product: schema.products,
          currency: schema.schools.currency,
        })
        .from(schema.learnerMemberships)
        .innerJoin(
          schema.products,
          and(
            eq(schema.products.schoolId, schema.learnerMemberships.schoolId),
            eq(schema.products.publicId, schema.learnerMemberships.entityId),
          ),
        )
        .innerJoin(schema.schools, eq(schema.schools.id, schema.learnerMemberships.schoolId))
        .where(
          and(
            eq(schema.learnerMemberships.schoolId, input.schoolId),
            eq(schema.learnerMemberships.publicId, input.membershipPublicId),
            eq(schema.learnerMemberships.entityType, "product"),
            eq(schema.learnerMemberships.status, "active"),
          ),
        )
        .limit(1);
      if (!row) return;
      const [plan] = await tx
        .select({ name: schema.storefrontPlans.name })
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.schoolId, input.schoolId),
            eq(schema.storefrontPlans.entityType, "product"),
            eq(schema.storefrontPlans.entityId, row.product.publicId),
            row.membership.paymentPlanId
              ? eq(schema.storefrontPlans.publicId, row.membership.paymentPlanId)
              : eq(schema.storefrontPlans.kind, "free"),
          ),
        )
        .limit(1);
      await createPurchaseAlerts(
        tx,
        {
          schoolId: input.schoolId,
          schoolAccountId: row.membership.schoolAccountId,
          paymentPublicId: `enrolment:${row.membership.publicId}`,
          membership: row.membership,
          amountMinor: 0,
          currency: row.currency,
          occurredAt: row.membership.createdAt,
          awaitingApproval: false,
          resourceType: "product",
          resourceId: row.product.publicId,
          productKind: row.product.kind,
          title: row.product.title,
          planName: plan?.name ?? "Free",
        },
        clock,
      );
    });
  } catch (error) {
    console.error("[CourseLit] Enrolment notification failed", {
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "commerce.enrolment_notification");
  }
}

/** The staff alert for a free trial that started. Marked "trial": nothing
 * was charged yet. */
export function trialAlertText(
  trial: Pick<Purchase, "resourceType" | "title" | "planName"> & { trialDays: number },
  who: string,
  amount: string,
  endsOn: string,
): { title: string; body: string } {
  const then = `It ends on ${endsOn}, when the first payment of ${amount} is due.`;
  if (trial.resourceType === "product") {
    return {
      title: `New trial: ${trial.title}`,
      body: `${who} started a ${trial.trialDays}-day free trial of ${trial.title} (${trial.planName}). ${then}`,
    };
  }
  return {
    title: `New trial member: ${trial.title}`,
    body: `${who} joined ${trial.title} on a ${trial.trialDays}-day free trial of the ${trial.planName} plan. ${then}`,
  };
}

/** The staff sale alert for the first payment after a free trial. The new
 * member was already announced when the trial started. */
export function conversionAlertText(
  purchase: Pick<Purchase, "resourceType" | "title" | "planName">,
  who: string,
  amount: string,
): { title: string; body: string } {
  return {
    title: `Trial converted: ${purchase.title}`,
    body:
      purchase.resourceType === "product"
        ? `${who}'s free trial of ${purchase.title} (${purchase.planName}) converted to a paid subscription. First payment: ${amount}.`
        : `${who}'s free trial of ${purchase.title} on the ${purchase.planName} plan converted to a paid subscription. First payment: ${amount}.`,
  };
}

async function createConversionAlert(tx: AppDb, purchase: Purchase, clock: Clock) {
  const who = await learnerAlertName(tx, purchase.schoolAccountId);
  await alertStaff(
    tx,
    purchase,
    {
      type: NEW_SALE_NOTIFICATION_TYPE,
      ...conversionAlertText(
        purchase,
        who,
        formatAmount(purchase.amountMinor, purchase.currency),
      ),
    },
    clock,
  );
}

/** A trial checkout with what its emails and alerts need. */
export type TrialCheckout = {
  schoolId: string;
  schoolName: string;
  schoolLocale: string;
  /** The zone the dates in its emails are in. */
  schoolTimeZone: string;
  schoolAccountId: string | null;
  attemptId: string;
  attemptPublicId: string;
  attemptStatus: string;
  resourceType: "product" | "community";
  resourceId: string;
  slug: string;
  title: string;
  planName: string;
  billingInterval: "month" | "year" | null;
  requiresPaymentMethod: boolean;
  /** The price after the trial, as fixed when the checkout started. */
  amountMinor: number;
  currency: string;
  trialDays: number | null;
  attemptTrialEndsAt: Date | null;
  membership: { id: string; createdAt: Date } | null;
};

type TrialSubscription = {
  id: string;
  trialEndsAt: Date | null;
  trialConvertedAt: Date | null;
};

/** What an email or alert about one checkout says, with or without a trial. */
export async function loadTrialCheckout(
  tx: AppDb,
  resourceType: "product" | "community",
  attemptId: string,
): Promise<TrialCheckout | null> {
  if (resourceType === "product") {
    const [row] = await tx
      .select({
        attempt: schema.storefrontCheckoutAttempts,
        product: schema.products,
        plan: schema.storefrontPlans,
        school: schema.schools,
        membership: schema.learnerMemberships,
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
      .innerJoin(
        schema.schools,
        eq(schema.schools.id, schema.storefrontCheckoutAttempts.schoolId),
      )
      .leftJoin(
        schema.learnerMemberships,
        eq(
          schema.learnerMemberships.id,
          schema.storefrontCheckoutAttempts.membershipId,
        ),
      )
      .where(eq(schema.storefrontCheckoutAttempts.id, attemptId))
      .limit(1);
    if (!row) return null;
    return {
      schoolId: row.school.id,
      schoolName: row.school.name,
      schoolLocale: row.school.locale,
      schoolTimeZone: emailTimeZone(row.school.timeZone),
      schoolAccountId: row.attempt.schoolAccountId,
      attemptId: row.attempt.id,
      attemptPublicId: row.attempt.publicId,
      attemptStatus: row.attempt.status,
      resourceType,
      resourceId: row.product.publicId,
      slug: row.product.slug || row.product.publicId,
      title: row.product.title,
      planName: row.plan.name,
      billingInterval: row.plan.billingInterval,
      requiresPaymentMethod: row.plan.trialRequiresPaymentMethod,
      amountMinor: row.attempt.amountMinor,
      currency: row.attempt.currency,
      trialDays: row.attempt.trialDays,
      attemptTrialEndsAt: row.attempt.trialEndsAt,
      membership: row.membership,
    };
  }
  const [row] = await tx
    .select({
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
      school: schema.schools,
      membership: schema.learnerMemberships,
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
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.communityCheckoutAttempts.schoolId),
    )
    .leftJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.communityCheckoutAttempts.membershipId),
    )
    .where(eq(schema.communityCheckoutAttempts.id, attemptId))
    .limit(1);
  if (!row) return null;
  return {
    schoolId: row.school.id,
    schoolName: row.school.name,
    schoolLocale: row.school.locale,
    schoolTimeZone: emailTimeZone(row.school.timeZone),
    schoolAccountId: row.attempt.schoolAccountId,
    attemptId: row.attempt.id,
    attemptPublicId: row.attempt.publicId,
    attemptStatus: row.attempt.status,
    resourceType,
    resourceId: row.community.publicId,
    slug: row.community.slug || row.community.publicId,
    title: row.community.name,
    planName: row.plan.name,
    billingInterval: row.plan.billingInterval,
    requiresPaymentMethod: row.plan.trialRequiresPaymentMethod,
    amountMinor: row.attempt.amountMinor,
    currency: row.attempt.currency,
    trialDays: row.attempt.trialDays,
    attemptTrialEndsAt: row.attempt.trialEndsAt,
    membership: row.membership,
  };
}

async function loadTrialSubscription(
  tx: AppDb,
  resourceType: "product" | "community",
  where: { attemptId: string } | { subscriptionId: string },
): Promise<(TrialSubscription & { checkoutId: string }) | null> {
  const table =
    resourceType === "product"
      ? schema.storefrontSubscriptions
      : schema.communitySubscriptions;
  const [row] = await tx
    .select({
      id: table.id,
      checkoutId: table.checkoutId,
      trialEndsAt: table.trialEndsAt,
      trialConvertedAt: table.trialConvertedAt,
    })
    .from(table)
    .where(
      "attemptId" in where
        ? eq(table.checkoutId, where.attemptId)
        : eq(table.id, where.subscriptionId),
    )
    .orderBy(desc(table.createdAt))
    .limit(1);
  return row ?? null;
}

/** The learner's address, unless they were erased or are being erased. */
export async function learnerEmail(
  tx: AppDb,
  schoolAccountId: string | null,
): Promise<string | null> {
  if (!schoolAccountId) return null;
  const [account] = await tx
    .select({
      email: schema.schoolAccounts.email,
      status: schema.schoolAccounts.status,
    })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, schoolAccountId))
    .limit(1);
  if (!account || account.status === "deletion_pending") return null;
  return account.email;
}

/** Where a learner manages (or cancels) the subscription. */
function manageSubscriptionUrl(origin: string, trial: TrialCheckout): string {
  return trial.resourceType === "product"
    ? `${origin}/dashboard/products#product-${encodeURIComponent(trial.resourceId)}`
    : `${origin}/dashboard`;
}

/** Trials this short get no reminder, so the start email names the charge. */
export const SHORT_TRIAL_DAYS = 3;

async function queueTrialStartedEmail(
  tx: AppDb,
  trial: TrialCheckout,
  endsAt: Date,
  clock: Clock,
) {
  const to = await learnerEmail(tx, trial.schoolAccountId);
  if (!to) return;
  const origin = await schoolSiteUrl(tx, trial.schoolId);
  if (!origin) return;
  const { locale, t, format } = createLearnerTranslator(trial.schoolLocale);
  const item = trial.title;
  const date = format.dateTime(endsAt, {
    dateStyle: "long",
    timeZone: trial.schoolTimeZone,
  });
  const amount = formatMoney(trial.amountMinor, trial.currency, { locale });
  const paragraphs = [
    t("emails.trialStarted.body", {
      item,
      school: trial.schoolName,
      plan: trial.planName,
      date,
    }),
    t("emails.trialStarted.priceAfter", {
      interval: trial.billingInterval ?? "month",
      price: amount,
    }),
    ...(trial.requiresPaymentMethod
      ? [
          ...((trial.trialDays ?? 0) <= SHORT_TRIAL_DAYS
            ? [t("emails.trialStarted.firstCharge", { amount, date })]
            : []),
          t("emails.trialStarted.cancel", { date }),
        ]
      : [t("emails.trialStarted.noCard", { date })]),
  ];
  const rendered = renderSchoolEmail({
    schoolName: trial.schoolName,
    lang: locale,
    paragraphs,
    button: {
      label:
        trial.resourceType === "product"
          ? t("emails.receipt.openItem", { item })
          : t("emails.receipt.goToCommunity"),
      url:
        trial.resourceType === "product"
          ? `${origin}/dashboard/courses/${encodeURIComponent(trial.resourceId)}`
          : `${origin}/dashboard`,
    },
    footer: {
      text: t("emails.receipt.footer"),
      link: {
        label: t("emails.trialStarted.manage"),
        url: manageSubscriptionUrl(origin, trial),
      },
    },
  });
  await queueSchoolEmail(
    tx,
    trial.schoolId,
    {
      to,
      subject: t("emails.trialStarted.subject", { item }),
      ...rendered,
      idempotencyKey: `trial-started:${trial.attemptId}`,
    },
    clock,
  );
}

/**
 * Sends the learner the "your free trial has started" email, in place of the
 * first-purchase welcome, and alerts the team about the new trial. Once per
 * checkout attempt (`checkoutId` is the attempt row id). Call it after the
 * trial-start transition has committed.
 *
 * Delivery problems never fail the caller.
 */
export async function notifyTrialStarted(
  db: AppDb,
  input: { resourceType: "product" | "community"; checkoutId: string },
  clock: Clock,
): Promise<void> {
  try {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      const trial = await loadTrialCheckout(tx, input.resourceType, input.checkoutId);
      if (!trial || trial.trialDays === null || trial.attemptStatus !== "trial_started")
        return;
      const subscription = await loadTrialSubscription(tx, input.resourceType, {
        attemptId: trial.attemptId,
      });
      const endsAt = subscription?.trialEndsAt ?? trial.attemptTrialEndsAt;
      if (!endsAt) return;
      if (
        !(await claimPayment(
          tx,
          trial.schoolId,
          `trial-started:${trial.attemptId}`,
          clock,
        ))
      ) {
        return;
      }
      await queueTrialStartedEmail(tx, trial, endsAt, clock);
      const purchase: AlertedPurchase = {
        schoolId: trial.schoolId,
        schoolAccountId: trial.schoolAccountId,
        paymentPublicId: `trial-started:${trial.attemptId}`,
        membership: trial.membership,
        amountMinor: trial.amountMinor,
        currency: trial.currency,
        occurredAt: clock.now(),
        awaitingApproval: false,
        resourceType: trial.resourceType,
        resourceId: trial.resourceId,
        title: trial.title,
        planName: trial.planName,
      };
      await alertStaff(
        tx,
        purchase,
        {
          type: NEW_SALE_NOTIFICATION_TYPE,
          ...trialAlertText(
            { ...trial, trialDays: trial.trialDays },
            await learnerAlertName(tx, purchase.schoolAccountId),
            formatAmount(trial.amountMinor, trial.currency),
            endsAt.toLocaleDateString("en-US", {
              dateStyle: "long",
              timeZone: trial.schoolTimeZone,
            }),
          ),
        },
        clock,
      );
    });
  } catch (error) {
    console.error("[CourseLit] Trial start notification failed", {
      resourceType: input.resourceType,
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "commerce.trial_started_notification");
  }
}

/**
 * Queues the "your trial has ended" email for an unconverted trial, once per
 * subscription. Runs inside the caller's transaction; `notifyTrialEnded` is
 * the safe wrapper. Returns whether an email was queued.
 */
export async function queueTrialEndedEmail(
  tx: AppDb,
  input: { resourceType: "product" | "community"; subscriptionId: string },
  clock: Clock,
): Promise<boolean> {
  const subscription = await loadTrialSubscription(tx, input.resourceType, {
    subscriptionId: input.subscriptionId,
  });
  if (!subscription?.trialEndsAt || subscription.trialConvertedAt) return false;
  const trial = await loadTrialCheckout(
    tx,
    input.resourceType,
    subscription.checkoutId,
  );
  if (!trial) return false;
  const to = await learnerEmail(tx, trial.schoolAccountId);
  if (!to) return false;
  const origin = await schoolSiteUrl(tx, trial.schoolId);
  if (!origin) return false;
  if (
    !(await claimPayment(tx, trial.schoolId, `trial-ended:${subscription.id}`, clock))
  ) {
    return false;
  }
  const { locale, t, format } = createLearnerTranslator(trial.schoolLocale);
  const item = trial.title;
  // A trial the provider ended early ended then, not on its planned end.
  const endedAt = new Date(
    Math.min(subscription.trialEndsAt.getTime(), clock.now().getTime()),
  );
  const rendered = renderSchoolEmail({
    schoolName: trial.schoolName,
    lang: locale,
    paragraphs: [
      t("emails.trialEnded.body", {
        item,
        date: format.dateTime(endedAt, {
          dateStyle: "long",
          timeZone: trial.schoolTimeZone,
        }),
      }),
      t("emails.trialEnded.subscribeHint"),
    ],
    button: {
      label: t("emails.trialEnded.subscribe", { item }),
      url: `${origin}/p/${encodeURIComponent(trial.slug)}`,
    },
  });
  await queueSchoolEmail(
    tx,
    trial.schoolId,
    {
      to,
      subject: t("emails.trialEnded.subject", { item }),
      ...rendered,
      idempotencyKey: `trial-ended:${subscription.id}`,
    },
    clock,
  );
  return true;
}

/**
 * Queues the "your trial ends on {date}" reminder for a running, unconverted
 * trial: the first charge's amount and date with a link to cancel, or, for a
 * trial without a card, a reminder to add one. Runs inside the trial-reminder
 * job's transaction, which has already claimed the subscription's
 * `trial_reminder_sent_at`, so it goes out once. Returns whether an email was
 * queued (not for an erased learner, a converted or ended trial, or a school
 * without a site).
 */
export async function queueTrialReminderEmail(
  tx: AppDb,
  input: { resourceType: "product" | "community"; subscriptionId: string },
  clock: Clock,
): Promise<boolean> {
  const subscription = await loadTrialSubscription(tx, input.resourceType, {
    subscriptionId: input.subscriptionId,
  });
  if (!subscription?.trialEndsAt || subscription.trialConvertedAt) return false;
  if (subscription.trialEndsAt.getTime() <= clock.now().getTime()) return false;
  const trial = await loadTrialCheckout(
    tx,
    input.resourceType,
    subscription.checkoutId,
  );
  if (!trial) return false;
  const to = await learnerEmail(tx, trial.schoolAccountId);
  if (!to) return false;
  const origin = await schoolSiteUrl(tx, trial.schoolId);
  if (!origin) return false;
  const { locale, t, format } = createLearnerTranslator(trial.schoolLocale);
  const item = trial.title;
  const date = format.dateTime(subscription.trialEndsAt, {
    dateStyle: "long",
    timeZone: trial.schoolTimeZone,
  });
  const amount = formatMoney(trial.amountMinor, trial.currency, { locale });
  const rendered = renderSchoolEmail({
    schoolName: trial.schoolName,
    lang: locale,
    paragraphs: [
      t("emails.trialReminder.body", { item, school: trial.schoolName, date }),
      ...(trial.requiresPaymentMethod
        ? [
            t("emails.trialReminder.firstCharge", { amount, date }),
            t("emails.trialStarted.priceAfter", {
              interval: trial.billingInterval ?? "month",
              price: amount,
            }),
            t("emails.trialReminder.cancel", { date }),
          ]
        : [
            t("emails.trialReminder.noCard", { date }),
            t("emails.trialStarted.priceAfter", {
              interval: trial.billingInterval ?? "month",
              price: amount,
            }),
          ]),
    ],
    button: {
      label: t("emails.trialStarted.manage"),
      url: manageSubscriptionUrl(origin, trial),
    },
  });
  await queueSchoolEmail(
    tx,
    trial.schoolId,
    {
      to,
      subject: t("emails.trialReminder.subject", { item, date }),
      ...rendered,
      idempotencyKey: `trial-reminder:${subscription.id}`,
      aboutCharge: trial.requiresPaymentMethod,
    },
    clock,
  );
  return true;
}

/**
 * Sends the learner "your trial has ended", with a link to subscribe, once
 * per subscription (`subscriptionId` is the storefront or community
 * subscription row id). Nothing for a trial that converted. Call it after
 * access has been ended.
 *
 * Delivery problems never fail the caller.
 */
export async function notifyTrialEnded(
  db: AppDb,
  input: { resourceType: "product" | "community"; subscriptionId: string },
  clock: Clock,
): Promise<void> {
  try {
    await db.transaction(async (rawTx) => {
      await queueTrialEndedEmail(rawTx as unknown as AppDb, input, clock);
    });
  } catch (error) {
    console.error("[CourseLit] Trial end notification failed", {
      resourceType: input.resourceType,
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "commerce.trial_ended_notification");
  }
}
