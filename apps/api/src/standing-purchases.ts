import type { Clock } from "@codelitdev/platform";
import { and, desc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  type LearnerMembershipRow,
  revokeLearnerMembership,
  upsertLearnerMembership,
} from "./learner-memberships.js";
import type { AppDb } from "./types.js";

/**
 * A learner can pay for the same thing twice (two tabs, two checkouts), but
 * has one membership for it, owned by the checkout that was paid last. When
 * that purchase ends, the membership must pass to the other one rather than
 * end: that money was not given back.
 */

type Plan = typeof schema.storefrontPlans.$inferSelect;

export type StandingPurchase = {
  sessionId: string;
  plan: Plan;
  /** The live subscription behind it; null when it is paid in full. */
  subscriptionId: string | null;
  subscriptionMethod: string | null;
};

/** The checkout whose purchase ends. */
export type EndedCheckout = {
  publicId: string;
  schoolId: string;
  schoolAccountId: string | null;
  createdAt: Date;
};

/**
 * Another purchase of the same product or community that still gives access: a
 * subscription or installment plan that runs, or a paid-up purchase. A paid-up
 * one counts only when it was paid while the ended checkout was already open.
 * Checkout refuses anyone who has access, so one paid before that had lost its
 * access already (staff removed the learner, or a plan change replaced it).
 */
export async function standingPurchase(
  db: AppDb,
  resource: { type: "product" | "community"; id: string },
  ended: EndedCheckout,
): Promise<StandingPurchase | null> {
  if (!ended.schoolAccountId) return null;
  const community = resource.type === "community";
  // The product and community tables have the columns read here in common.
  const [attempts, subscriptions, invoices] = (
    community
      ? [
          schema.communityCheckoutAttempts,
          schema.communitySubscriptions,
          schema.communityInvoices,
        ]
      : [
          schema.storefrontCheckoutAttempts,
          schema.storefrontSubscriptions,
          schema.storefrontInvoices,
        ]
  ) as [
    typeof schema.storefrontCheckoutAttempts,
    typeof schema.storefrontSubscriptions,
    typeof schema.storefrontInvoices,
  ];
  const rows = await db
    .select({
      id: attempts.id,
      publicId: attempts.publicId,
      status: attempts.status,
      provider: attempts.provider,
      completedAt: attempts.completedAt,
      plan: schema.storefrontPlans,
      subscriptionId: subscriptions.providerSubscriptionId,
    })
    .from(attempts)
    .innerJoin(schema.storefrontPlans, eq(schema.storefrontPlans.id, attempts.planId))
    .leftJoin(
      subscriptions,
      and(
        eq(subscriptions.checkoutId, attempts.id),
        eq(subscriptions.status, "active"),
        community
          ? isNull(schema.communitySubscriptions.supersededByCheckoutId)
          : undefined,
      ),
    )
    .where(
      and(
        eq(attempts.schoolId, ended.schoolId),
        eq(attempts.schoolAccountId, ended.schoolAccountId),
        eq(
          community
            ? schema.communityCheckoutAttempts.communityId
            : schema.storefrontCheckoutAttempts.productId,
          resource.id,
        ),
        ne(attempts.publicId, ended.publicId),
        inArray(attempts.status, ["paid", "trial_started"]),
      ),
    )
    .orderBy(desc(attempts.createdAt));
  for (const { plan, ...row } of rows) {
    if (!row.subscriptionId) {
      if (plan.kind === "subscription" || row.status !== "paid") continue;
      if (!row.completedAt || row.completedAt < ended.createdAt) continue;
      if (plan.kind === "installment") {
        const paid = await db
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.checkoutId, row.id), eq(invoices.status, "paid")));
        if (!plan.installmentCount || paid.length < plan.installmentCount) continue;
      }
    }
    return {
      sessionId: row.publicId,
      plan,
      subscriptionId: row.subscriptionId,
      subscriptionMethod: row.subscriptionId ? row.provider : null,
    };
  }
  return community ? null : standingAddOn(db, resource.id, ended);
}

/** The product bought as the add-on of another order, which is always paid once. */
async function standingAddOn(
  db: AppDb,
  productId: string,
  ended: EndedCheckout,
): Promise<StandingPurchase | null> {
  const product = schema.storefrontCheckoutAttempts;
  const community = schema.communityCheckoutAttempts;
  const bought = (attempts: typeof product | typeof community) =>
    and(
      eq(attempts.schoolAccountId, ended.schoolAccountId!),
      eq(attempts.status, "paid"),
      ne(attempts.publicId, ended.publicId),
      gte(attempts.completedAt, ended.createdAt),
    );
  const [row] = await db
    .select({
      productCheckout: product.publicId,
      communityCheckout: community.publicId,
      plan: schema.storefrontPlans,
    })
    .from(schema.checkoutItems)
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.checkoutItems.planId),
    )
    .leftJoin(product, eq(product.id, schema.checkoutItems.storefrontCheckoutId))
    .leftJoin(community, eq(community.id, schema.checkoutItems.communityCheckoutId))
    .where(
      and(
        eq(schema.checkoutItems.schoolId, ended.schoolId),
        eq(schema.checkoutItems.role, "add_on"),
        eq(schema.checkoutItems.productId, productId),
        or(bought(product), bought(community)),
      ),
    )
    .orderBy(desc(schema.checkoutItems.createdAt))
    .limit(1);
  const sessionId = row?.productCheckout ?? row?.communityCheckout;
  if (!row || !sessionId) return null;
  return { sessionId, plan: row.plan, subscriptionId: null, subscriptionMethod: null };
}

/** The status a membership has, or returns to when its ban or suspension ends. */
export function standingStatus(
  membership: Pick<LearnerMembershipRow, "status" | "statusBeforeBan">,
): LearnerMembershipRow["status"] {
  return membership.status === "banned"
    ? (membership.statusBeforeBan ?? membership.status)
    : membership.status;
}

/**
 * Ends the access a checkout gave to a product, or passes it to another
 * purchase of that product. Does nothing once another checkout owns the
 * membership. Returns whether the learner lost the product.
 */
export async function endProductAccess(
  db: AppDb,
  membershipId: string,
  ended: EndedCheckout,
  status: "expired" | "payment_failed" | "rejected",
  clock: Clock,
  options: Parameters<typeof revokeLearnerMembership>[4] = {},
): Promise<boolean> {
  const [row] = await db
    .select({ membership: schema.learnerMemberships, productId: schema.products.id })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.products,
      and(
        eq(schema.products.schoolId, schema.learnerMemberships.schoolId),
        eq(schema.products.publicId, schema.learnerMemberships.entityId),
      ),
    )
    .where(eq(schema.learnerMemberships.id, membershipId))
    .limit(1);
  const held =
    row?.membership.sessionId === ended.publicId &&
    ["active", "payment_failed"].includes(standingStatus(row.membership));
  // A failed renewal may still recover, so it keeps the membership.
  const standing =
    held && status !== "payment_failed"
      ? await standingPurchase(db, { type: "product", id: row.productId }, ended)
      : null;
  if (row && standing) {
    await upsertLearnerMembership(
      db,
      {
        schoolId: row.membership.schoolId,
        schoolAccountId: row.membership.schoolAccountId,
        entityType: "product",
        entityId: row.membership.entityId,
        paymentPlanId: standing.plan.publicId,
        status: "active",
        sessionId: standing.sessionId,
        subscriptionId: standing.subscriptionId,
        subscriptionMethod: standing.subscriptionMethod,
      },
      clock,
    );
    return false;
  }
  return revokeLearnerMembership(db, membershipId, status, clock, {
    ...options,
    ownedBy: ended.publicId,
  });
}
