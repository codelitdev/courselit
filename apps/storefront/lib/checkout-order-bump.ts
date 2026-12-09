/**
 * The order bump on the checkout page: one add-on product the learner can tick
 * to buy along with the plan. The API prices it; this only decides what shows.
 */

import type { MediaRef } from "@courselit/api-contract";

export type CheckoutOrderBump = {
  id: string;
  headline: string | null;
  description: string | null;
  product: {
    id: string;
    title: string;
    kind: "course" | "download";
    featuredImage: MediaRef | null;
  };
  listAmountMinor: number;
  amountMinor: number;
  selected: boolean;
};

export type CheckoutItemLine = {
  kind: "main" | "add_on";
  title: string;
  planName: string;
  amountMinor: number;
  discountAmountMinor: number;
};

type SessionForBump = {
  status: "open" | "completed" | "expired";
  checkoutId: string | null;
  orderBump: CheckoutOrderBump | null;
  items: CheckoutItemLine[];
};

/**
 * The offer to show, or null. It shows only on an open session for the plan
 * the learner has chosen; once payment starts the order is fixed.
 */
export function visibleOrderBump(
  session: SessionForBump,
  options: { sessionMatchesPlan: boolean },
): CheckoutOrderBump | null {
  if (!session.orderBump || !options.sessionMatchesPlan) return null;
  if (session.status !== "open" || session.checkoutId) return null;
  return session.orderBump;
}

/** The add-on sells below its own price. */
export function orderBumpOnSpecial(bump: CheckoutOrderBump): boolean {
  return bump.amountMinor < bump.listAmountMinor;
}

/** The headline the creator wrote, else the default with the product's name. */
export function orderBumpHeadline(
  bump: CheckoutOrderBump,
  defaultHeadline: (values: { product: string }) => string,
): string {
  return bump.headline?.trim() || defaultHeadline({ product: bump.product.title });
}

/** Item lines to list in the summary: only when there is more than one. */
export function summaryItemLines(session: SessionForBump): CheckoutItemLine[] {
  return session.items.length > 1 ? session.items : [];
}

export const ORDER_BUMP_ERROR_REASONS = [
  "order_bump_already_owned",
  "order_bump_unavailable",
] as const;
export type OrderBumpErrorReason = (typeof ORDER_BUMP_ERROR_REASONS)[number];

/** A start refused over the add-on, from the API's error body. */
export function orderBumpErrorReason(body: unknown): OrderBumpErrorReason | null {
  if (!body || typeof body !== "object") return null;
  const reason = (body as { details?: { reason?: unknown } }).details?.reason;
  return ORDER_BUMP_ERROR_REASONS.includes(reason as OrderBumpErrorReason)
    ? (reason as OrderBumpErrorReason)
    : null;
}
