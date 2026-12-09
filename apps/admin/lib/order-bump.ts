import type { PlanOrderBump } from "@courselit/api-contract";
import { formatMoney } from "@courselit/api-contract/money";
import { createLearnerTranslator } from "@courselit/learner-i18n";

/** Readable copy for the API's order bump refusals. */
export const ORDER_BUMP_REASON_MESSAGES: Readonly<Record<string, string>> = {
  order_bump_plan_not_one_time: "Order bumps work on one-time plans only.",
  order_bump_community_requires_approval:
    "Order bumps need the community to accept members automatically.",
  order_bump_add_on_not_found: "Pick a product to offer.",
  order_bump_same_product: "Offer a different product than the one being bought.",
  order_bump_add_on_included:
    "This plan already includes that product. Offer one it doesn't include.",
  order_bump_add_on_unavailable:
    "That product needs to be live with a one-time plan before you can offer it.",
  order_bump_special_price_too_high:
    "The special price can't be higher than the product's own price.",
};

export function orderBumpErrorMessage(
  reason: string | null | undefined,
): string | null {
  return (reason && ORDER_BUMP_REASON_MESSAGES[reason]) || null;
}

/** Only one-time plans can carry an order bump. */
export function canHaveOrderBump(plan: { kind: string; status: string }): boolean {
  return plan.kind === "one_time" && plan.status === "active";
}

/** The plan list's line for an offer: "Workbook, $19.00" plus its state. */
export function orderBumpSummary(
  bump: PlanOrderBump,
  currency: string,
): { label: string; state: "live" | "paused" | "unavailable" } {
  const price =
    bump.amountMinor === null ? null : formatMoney(bump.amountMinor, currency);
  return {
    label: price ? `${bump.addOnProductTitle}, ${price}` : bump.addOnProductTitle,
    state: !bump.available ? "unavailable" : bump.enabled ? "live" : "paused",
  };
}

export function orderBumpUnavailableText(
  reason: PlanOrderBump["unavailableReason"],
): string | null {
  switch (reason) {
    case "plan_not_eligible":
      return "Not shown: order bumps work on one-time plans only.";
    case "add_on_unavailable":
      return "Not shown: the offered product isn't live or has no one-time plan.";
    case "community_requires_approval":
      return "Not shown: the community approves new members.";
    case "add_on_included":
      return "Not shown: this plan already includes the offered product.";
    default:
      return null;
  }
}

/**
 * What learners see when the headline is left empty, in the school's
 * language, so the creator knows the default before writing their own.
 */
export function defaultOrderBumpHeadline(
  locale: unknown,
  productTitle: string,
): string {
  return createLearnerTranslator(locale).t("checkout.orderBump.defaultHeadline", {
    product: productTitle,
  });
}

/** The take rate as a whole percentage, or a dash when the offer wasn't shown. */
export function orderBumpTakeRateText(takeRate: number | null): string {
  return takeRate === null ? "—" : `${Math.round(takeRate * 100)}%`;
}

/** The counts behind the take rate, under the figure. */
export function orderBumpTakeRateDetail({
  shown,
  taken,
}: {
  shown: number;
  taken: number;
}): string {
  if (shown === 0) return "Not shown at checkout in this period";
  return `${taken.toLocaleString()} of ${shown.toLocaleString()} ${
    shown === 1 ? "checkout" : "checkouts"
  } that showed it`;
}
