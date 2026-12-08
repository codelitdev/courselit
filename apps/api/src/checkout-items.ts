import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { CheckoutPricing } from "./coupons.js";
import * as schema from "./db/schema/index.js";
import { netAmount } from "./revenue.js";
import type { AppDb } from "./types.js";

type CheckoutItemRow = typeof schema.checkoutItems.$inferSelect;

/** Records the item a learner came to buy, when its checkout is created. */
export async function insertMainCheckoutItem(
  db: AppDb,
  input:
    | {
        checkout: "storefront";
        attempt: { id: string; schoolId: string; planId: string; currency: string };
        productId: string;
        pricing: CheckoutPricing;
      }
    | {
        checkout: "community";
        attempt: { id: string; schoolId: string; planId: string; currency: string };
        communityId: string;
        pricing: CheckoutPricing;
      },
  clock: Clock,
): Promise<void> {
  const { attempt, pricing } = input;
  await db.insert(schema.checkoutItems).values({
    id: uuidv7(clock),
    publicId: createPublicId("cki", clock),
    schoolId: attempt.schoolId,
    storefrontCheckoutId: input.checkout === "storefront" ? attempt.id : null,
    communityCheckoutId: input.checkout === "community" ? attempt.id : null,
    role: "main",
    entityType: input.checkout === "storefront" ? "product" : "community",
    productId: input.checkout === "storefront" ? input.productId : null,
    communityId: input.checkout === "community" ? input.communityId : null,
    planId: attempt.planId,
    currency: attempt.currency,
    listAmountMinor: pricing.subtotalAmountMinor,
    amountMinor: pricing.subtotalAmountMinor,
    discountAmountMinor: pricing.coupon ? pricing.discountAmountMinor : 0,
    createdAt: clock.now(),
  });
}

/**
 * Splits what a payment brought in across its checkout's items, in
 * proportion to what each item cost after its discount. Largest remainders
 * get the leftover minor units, so the parts always add up to the whole. A
 * checkout with one item gets everything; one whose items cost nothing
 * splits evenly.
 */
export function splitAmountByItems<
  T extends { amountMinor: number; discountAmountMinor: number },
>(amount: number, items: readonly T[]): { item: T; amountMinor: number }[] {
  if (items.length === 0) return [];
  if (items.length === 1) return [{ item: items[0]!, amountMinor: amount }];
  const weights = items.map((item) =>
    Math.max(item.amountMinor - item.discountAmountMinor, 0),
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const shares = weights.map((weight) =>
    total === 0 ? amount / items.length : (amount * weight) / total,
  );
  const parts = shares.map((share) => Math.floor(share));
  let left = amount - parts.reduce((sum, part) => sum + part, 0);
  const order = shares
    .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index]! += 1;
    left -= 1;
  }
  return items.map((item, index) => ({ item, amountMinor: parts[index]! }));
}

export type ProductSale = { productId: string; date: Date; amountMinor: number };

/**
 * Money received for the given products: each succeeded payment in
 * `currency` (less partial refunds) that bought one of them, product or
 * community checkout alike, split across its checkout's items.
 */
export async function productSales(
  db: AppDb,
  input: {
    schoolId: string;
    productIds: readonly string[];
    currency: string;
    from?: Date;
  },
): Promise<ProductSale[]> {
  if (input.productIds.length === 0) return [];
  const currency = input.currency.toUpperCase();
  const productItems = db
    .select({ id: schema.checkoutItems.storefrontCheckoutId })
    .from(schema.checkoutItems)
    .where(
      and(
        eq(schema.checkoutItems.schoolId, input.schoolId),
        inArray(schema.checkoutItems.productId, [...input.productIds]),
      ),
    );
  const communityItems = db
    .select({ id: schema.checkoutItems.communityCheckoutId })
    .from(schema.checkoutItems)
    .where(
      and(
        eq(schema.checkoutItems.schoolId, input.schoolId),
        inArray(schema.checkoutItems.productId, [...input.productIds]),
      ),
    );
  const [storefrontPayments, communityPayments] = await Promise.all([
    db
      .select({
        checkoutId: schema.storefrontPayments.checkoutId,
        amountMinor: schema.storefrontPayments.amountMinor,
        refundedAmountMinor: schema.storefrontPayments.refundedAmountMinor,
        date: schema.storefrontPayments.occurredAt,
      })
      .from(schema.storefrontPayments)
      .innerJoin(
        schema.storefrontCheckoutAttempts,
        eq(schema.storefrontCheckoutAttempts.id, schema.storefrontPayments.checkoutId),
      )
      .where(
        and(
          eq(schema.storefrontCheckoutAttempts.schoolId, input.schoolId),
          inArray(schema.storefrontCheckoutAttempts.id, productItems),
          eq(schema.storefrontPayments.status, "succeeded"),
          eq(sql`upper(${schema.storefrontPayments.currency})`, currency),
          input.from
            ? gte(schema.storefrontPayments.occurredAt, input.from)
            : undefined,
        ),
      ),
    db
      .select({
        checkoutId: schema.communityPayments.checkoutId,
        amountMinor: schema.communityPayments.amountMinor,
        refundedAmountMinor: schema.communityPayments.refundedAmountMinor,
        date: schema.communityPayments.occurredAt,
      })
      .from(schema.communityPayments)
      .innerJoin(
        schema.communityCheckoutAttempts,
        eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
      )
      .where(
        and(
          eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
          inArray(schema.communityCheckoutAttempts.id, communityItems),
          eq(schema.communityPayments.status, "succeeded"),
          eq(sql`upper(${schema.communityPayments.currency})`, currency),
          input.from ? gte(schema.communityPayments.occurredAt, input.from) : undefined,
        ),
      ),
  ]);
  const storefrontIds = [...new Set(storefrontPayments.map((row) => row.checkoutId))];
  const communityIds = [...new Set(communityPayments.map((row) => row.checkoutId))];
  const [storefrontItems, communityItemRows] = await Promise.all([
    storefrontIds.length === 0
      ? Promise.resolve([] as CheckoutItemRow[])
      : db
          .select()
          .from(schema.checkoutItems)
          .where(inArray(schema.checkoutItems.storefrontCheckoutId, storefrontIds)),
    communityIds.length === 0
      ? Promise.resolve([] as CheckoutItemRow[])
      : db
          .select()
          .from(schema.checkoutItems)
          .where(inArray(schema.checkoutItems.communityCheckoutId, communityIds)),
  ]);
  const itemsByCheckout = new Map<string, CheckoutItemRow[]>();
  for (const item of [...storefrontItems, ...communityItemRows]) {
    const key = item.storefrontCheckoutId ?? item.communityCheckoutId!;
    const list = itemsByCheckout.get(key) ?? [];
    list.push(item);
    itemsByCheckout.set(key, list);
  }
  for (const list of itemsByCheckout.values()) {
    list.sort((a, b) => (a.role === b.role ? 0 : a.role === "main" ? -1 : 1));
  }
  const wanted = new Set(input.productIds);
  const sales: ProductSale[] = [];
  for (const payment of [...storefrontPayments, ...communityPayments]) {
    const items = itemsByCheckout.get(payment.checkoutId) ?? [];
    for (const { item, amountMinor } of splitAmountByItems(netAmount(payment), items)) {
      if (item.productId && wanted.has(item.productId)) {
        sales.push({ productId: item.productId, date: payment.date, amountMinor });
      }
    }
  }
  return sales;
}

/**
 * Audit action recorded the first time a checkout session shows an order
 * bump. Sessions are deleted after they expire; this record stays.
 */
export const ORDER_BUMP_SHOWN_ACTION = "checkout.order_bump_shown";

/** What a product's order bump did: offers shown, add-ons bought, money taken. */
export type OrderBumpActivity = {
  /** The product has an order bump on one of its plans right now. */
  offered: boolean;
  /** When checkout sessions for the product first showed the offer. */
  shown: Date[];
  /** Paid add-ons bought with the product: the add-on's share of each payment. */
  taken: { date: Date; amountMinor: number }[];
};

/**
 * Order bump activity for checkouts of one product (the main item), from
 * `from` on. Only product checkouts count: community plans carry their own
 * offers. Money is the add-on's share of each succeeded payment in
 * `currency`, less partial refunds, as in `productSales`.
 */
export async function productOrderBumpActivity(
  db: AppDb,
  input: { schoolId: string; productId: string; productPublicId: string; currency: string; from: Date },
): Promise<OrderBumpActivity> {
  const currency = input.currency.toUpperCase();
  const [offers, sessions, payments] = await Promise.all([
    db
      .select({ id: schema.checkoutOffers.id })
      .from(schema.checkoutOffers)
      .innerJoin(
        schema.storefrontPlans,
        eq(schema.storefrontPlans.id, schema.checkoutOffers.sourcePlanId),
      )
      .where(
        and(
          eq(schema.checkoutOffers.schoolId, input.schoolId),
          eq(schema.storefrontPlans.entityType, "product"),
          eq(schema.storefrontPlans.entityId, input.productPublicId),
        ),
      )
      .limit(1),
    db
      .select({ shownAt: schema.auditEvents.createdAt })
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.schoolId, input.schoolId),
          eq(schema.auditEvents.action, ORDER_BUMP_SHOWN_ACTION),
          eq(schema.auditEvents.resourceType, "product"),
          eq(schema.auditEvents.resourceId, input.productPublicId),
          gte(schema.auditEvents.createdAt, input.from),
        ),
      ),
    db
      .select({
        checkoutId: schema.storefrontPayments.checkoutId,
        amountMinor: schema.storefrontPayments.amountMinor,
        refundedAmountMinor: schema.storefrontPayments.refundedAmountMinor,
        date: schema.storefrontPayments.occurredAt,
      })
      .from(schema.storefrontPayments)
      .innerJoin(
        schema.storefrontCheckoutAttempts,
        eq(schema.storefrontCheckoutAttempts.id, schema.storefrontPayments.checkoutId),
      )
      .where(
        and(
          eq(schema.storefrontCheckoutAttempts.schoolId, input.schoolId),
          eq(schema.storefrontCheckoutAttempts.productId, input.productId),
          inArray(
            schema.storefrontCheckoutAttempts.id,
            db
              .select({ id: schema.checkoutItems.storefrontCheckoutId })
              .from(schema.checkoutItems)
              .where(
                and(
                  eq(schema.checkoutItems.schoolId, input.schoolId),
                  eq(schema.checkoutItems.role, "add_on"),
                ),
              ),
          ),
          eq(schema.storefrontPayments.status, "succeeded"),
          eq(sql`upper(${schema.storefrontPayments.currency})`, currency),
          gte(schema.storefrontPayments.occurredAt, input.from),
        ),
      ),
  ]);
  const checkoutIds = [...new Set(payments.map((row) => row.checkoutId))];
  const items =
    checkoutIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.checkoutItems)
          .where(inArray(schema.checkoutItems.storefrontCheckoutId, checkoutIds));
  const itemsByCheckout = new Map<string, CheckoutItemRow[]>();
  for (const item of items) {
    const list = itemsByCheckout.get(item.storefrontCheckoutId!) ?? [];
    list.push(item);
    itemsByCheckout.set(item.storefrontCheckoutId!, list);
  }
  const taken: OrderBumpActivity["taken"] = [];
  for (const payment of payments) {
    const list = (itemsByCheckout.get(payment.checkoutId) ?? []).sort((a, b) =>
      a.role === b.role ? 0 : a.role === "main" ? -1 : 1,
    );
    const addOn = splitAmountByItems(netAmount(payment), list).find(
      (part) => part.item.role === "add_on",
    );
    if (addOn) taken.push({ date: payment.date, amountMinor: addOn.amountMinor });
  }
  return {
    offered: offers.length > 0,
    shown: sessions.map((row) => row.shownAt),
    taken,
  };
}
