import type { Clock } from "@codelitdev/platform";
import { formatMoney } from "@courselit/api-contract/money";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { schoolSiteUrl } from "./membership-events.js";
import {
  alertStaff,
  claimPayment,
  formatAmount,
  learnerAlertName,
  learnerEmail,
  loadTrialCheckout,
  NEW_SALE_NOTIFICATION_TYPE,
  type TrialCheckout,
} from "./purchase-notifications.js";
import { queueSchoolEmail, renderSchoolEmail } from "./school-emails.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

type ResourceType = "product" | "community";

/**
 * The things a checkout bought (the plan, then its add-on) that the learner
 * can open right now. Compared before and after a refund, it says what the
 * refund took away.
 */
export async function openCheckoutItems(
  db: AppDb,
  input: { resourceType: ResourceType; checkoutId: string },
): Promise<string[]> {
  const main =
    input.resourceType === "product"
      ? await db
          .select({ title: schema.products.title })
          .from(schema.storefrontCheckoutAttempts)
          .innerJoin(
            schema.products,
            eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
          )
          .innerJoin(
            schema.learnerMemberships,
            eq(
              schema.learnerMemberships.id,
              schema.storefrontCheckoutAttempts.membershipId,
            ),
          )
          .where(
            and(
              eq(schema.storefrontCheckoutAttempts.id, input.checkoutId),
              eq(schema.learnerMemberships.status, "active"),
            ),
          )
      : await db
          .select({ title: schema.communities.name })
          .from(schema.communityCheckoutAttempts)
          .innerJoin(
            schema.communities,
            eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
          )
          .innerJoin(
            schema.learnerMemberships,
            eq(
              schema.learnerMemberships.id,
              schema.communityCheckoutAttempts.membershipId,
            ),
          )
          .where(
            and(
              eq(schema.communityCheckoutAttempts.id, input.checkoutId),
              eq(schema.learnerMemberships.status, "active"),
            ),
          );
  const addOns = await db
    .select({ title: schema.products.title })
    .from(schema.checkoutItems)
    .innerJoin(schema.products, eq(schema.products.id, schema.checkoutItems.productId))
    .innerJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.checkoutItems.membershipId),
    )
    .where(
      and(
        eq(
          input.resourceType === "product"
            ? schema.checkoutItems.storefrontCheckoutId
            : schema.checkoutItems.communityCheckoutId,
          input.checkoutId,
        ),
        eq(schema.checkoutItems.role, "add_on"),
        eq(schema.learnerMemberships.status, "active"),
      ),
    );
  return [...main, ...addOns].map((row) => row.title);
}

const englishList = new Intl.ListFormat("en-US", { type: "conjunction" });

/** The staff alert for a full refund. */
export function refundAlertText(
  refund: Pick<TrialCheckout, "title" | "planName"> & { endedItems: string[] },
  who: string,
  amount: string,
): { title: string; body: string } {
  return {
    title: `Refund: ${refund.title}`,
    body: `${who}'s payment of ${amount} for ${refund.title} (${refund.planName}) was refunded.${
      refund.endedItems.length
        ? ` They no longer have access to ${englishList.format(refund.endedItems)}.`
        : ""
    }`,
  };
}

/**
 * Tells the learner, from the school, that a payment was refunded in full and
 * what they can no longer open, and tells the team. Once per payment. Call it
 * after the refund has committed; delivery problems never fail the caller.
 */
export async function notifyPaymentRefunded(
  db: AppDb,
  input: {
    resourceType: ResourceType;
    checkoutId: string;
    payment: { publicId: string; amountMinor: number; currency: string };
    /** What the learner could open before the refund and can't now. */
    endedItems: string[];
  },
  clock: Clock,
): Promise<void> {
  // A free order has no money to give back.
  if (input.payment.amountMinor === 0) return;
  try {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      const checkout = await loadTrialCheckout(tx, input.resourceType, input.checkoutId);
      if (!checkout) return;
      const { payment, endedItems } = input;
      if (
        !(await claimPayment(
          tx,
          checkout.schoolId,
          `refunded:${payment.publicId}`,
          clock,
        ))
      ) {
        return;
      }
      const to = await learnerEmail(tx, checkout.schoolAccountId);
      const origin = await schoolSiteUrl(tx, checkout.schoolId);
      if (to && origin) {
        const { locale, t, format } = createLearnerTranslator(checkout.schoolLocale);
        const item = checkout.title;
        await queueSchoolEmail(
          tx,
          checkout.schoolId,
          {
            to,
            subject: t("emails.refunded.subject", { item }),
            ...renderSchoolEmail({
              schoolName: checkout.schoolName,
              lang: locale,
              paragraphs: [
                t("emails.refunded.body", {
                  item,
                  amount: formatMoney(payment.amountMinor, payment.currency, { locale }),
                }),
                ...(endedItems.length
                  ? [
                      t("emails.refunded.accessEnded", {
                        items: format.list(endedItems),
                      }),
                    ]
                  : []),
                t("emails.receipt.orderNumber", { order: checkout.attemptPublicId }),
              ],
              button: {
                label: t("emails.receipt.viewPurchases"),
                url: `${origin}/dashboard/account/purchases`,
              },
            }),
            idempotencyKey: `refunded:${payment.publicId}`,
          },
          clock,
        );
      }
      await alertStaff(
        tx,
        checkout,
        {
          type: NEW_SALE_NOTIFICATION_TYPE,
          ...refundAlertText(
            { ...checkout, endedItems },
            await learnerAlertName(tx, checkout.schoolAccountId),
            formatAmount(payment.amountMinor, payment.currency),
          ),
        },
        clock,
      );
    });
  } catch (error) {
    console.error("[CourseLit] Refund notification failed", {
      resourceType: input.resourceType,
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "commerce.refund_notification");
  }
}

/** The staff alert for a learner cancelling a product subscription or trial. */
export function subscriptionCancelledAlertText(
  subscription: Pick<TrialCheckout, "title" | "planName"> & { trialing: boolean },
  who: string,
  accessUntil: string | null,
  ended = false,
): { title: string; body: string } {
  const { title, planName, trialing } = subscription;
  return {
    title: `${trialing ? "Trial" : "Subscription"} cancelled: ${title}`,
    body: `${who} cancelled their ${trialing ? "free trial of" : "subscription to"} ${title} (${planName}). They ${
      ended
        ? "had a failed payment, so it ended at once"
        : `keep access until ${accessUntil ?? "the end of their current billing period"}`
    }, and won't be charged${trialing ? "" : " again"}.`,
  };
}

/**
 * Confirms to a learner, from the school, that their product subscription or
 * free trial is cancelled and when access ends, and tells the team when the
 * learner did it themselves. Once per billing period. Communities have their
 * own notice (see notifyCommunityMemberLeft). Call it after the cancellation
 * has committed; delivery problems never fail the caller.
 */
export async function notifyProductSubscriptionCancelled(
  db: AppDb,
  input: {
    checkoutId: string;
    subscriptionId: string;
    /** When access ends; null if the provider didn't say. */
    accessUntil: Date | null;
    trialing: boolean;
    /** It ended at once, because its last payment had failed. */
    ended?: boolean;
    cancelledBy: "learner" | "staff";
  },
  clock: Clock,
): Promise<void> {
  try {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      const checkout = await loadTrialCheckout(tx, "product", input.checkoutId);
      if (!checkout) return;
      const key = `subscription-cancelled:${input.subscriptionId}:${
        input.accessUntil?.toISOString() ?? "period-end"
      }`;
      if (!(await claimPayment(tx, checkout.schoolId, key, clock))) return;
      const to = await learnerEmail(tx, checkout.schoolAccountId);
      const origin = await schoolSiteUrl(tx, checkout.schoolId);
      if (to && origin) {
        const { locale, t, format } = createLearnerTranslator(checkout.schoolLocale);
        const item = checkout.title;
        await queueSchoolEmail(
          tx,
          checkout.schoolId,
          {
            to,
            subject: t(
              input.trialing
                ? "emails.subscriptionCancelled.trialSubject"
                : "emails.subscriptionCancelled.subject",
              { item },
            ),
            ...renderSchoolEmail({
              schoolName: checkout.schoolName,
              lang: locale,
              paragraphs: [
                t(
                  input.trialing
                    ? "emails.subscriptionCancelled.trialBody"
                    : "emails.subscriptionCancelled.body",
                  { item },
                ),
                ...(input.ended
                  ? []
                  : [
                      input.accessUntil
                        ? t("emails.subscriptionCancelled.accessUntil", {
                            item,
                            date: format.dateTime(input.accessUntil, {
                              dateStyle: "long",
                              timeZone: checkout.schoolTimeZone,
                            }),
                          })
                        : t("emails.subscriptionCancelled.accessUntilPeriodEnd", { item }),
                    ]),
              ],
              button: input.ended
                ? {
                    label: t("emails.receipt.viewPurchases"),
                    url: `${origin}/dashboard/account/purchases`,
                  }
                : {
                    label: t("emails.receipt.openItem", { item }),
                    url: `${origin}/dashboard/courses/${encodeURIComponent(checkout.resourceId)}`,
                  },
            }),
            idempotencyKey: key,
          },
          clock,
        );
      }
      if (input.cancelledBy === "staff") return;
      await alertStaff(
        tx,
        checkout,
        {
          type: NEW_SALE_NOTIFICATION_TYPE,
          ...subscriptionCancelledAlertText(
            { ...checkout, trialing: input.trialing },
            await learnerAlertName(tx, checkout.schoolAccountId),
            input.accessUntil?.toLocaleDateString("en-US", {
              dateStyle: "long",
              timeZone: checkout.schoolTimeZone,
            }) ?? null,
            input.ended,
          ),
        },
        clock,
      );
    });
  } catch (error) {
    console.error("[CourseLit] Subscription cancellation notification failed", {
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "commerce.subscription_cancelled_notification");
  }
}
