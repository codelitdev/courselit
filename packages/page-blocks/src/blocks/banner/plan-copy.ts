import { type BlocksText, englishBlocksText } from "../../i18n";
import type { CourseLitPlan } from "../shared/types";
import { planAmount } from "../shared/utils";

/** A way to buy the product: one of its own plans, or a plan of the community
 * that includes it. */
export type BuyOption = { plan: CourseLitPlan; source: "product" | "community" };

export type BuyOptionCopy = {
  price: string;
  /** Shown after the price, e.g. "/ month". Empty for one-off prices. */
  unit: string;
  /** One line under the plan's name. */
  detail: string;
  /** The button's default caption. */
  cta: string;
  /** Small print under the button. */
  finePrint: string;
};

/** Every way to buy, product plans first, and the one to select at first. */
export function buyOptions(
  productPlans: CourseLitPlan[],
  communityPlans: CourseLitPlan[],
): { options: BuyOption[]; initial: BuyOption | undefined } {
  const options: BuyOption[] = [
    ...productPlans.map((plan) => ({ plan, source: "product" as const })),
    ...communityPlans.map((plan) => ({ plan, source: "community" as const })),
  ];
  const initial =
    options.find((option) => option.source === "product" && option.plan.isDefault) ??
    options[0];
  return { options, initial };
}

/** Wording for one way to buy, in the language of `text` (English by
 * default). Button captions match main: "Buy now" and "Get for free". */
export function buyOptionCopy(
  { plan, source }: BuyOption,
  { leadMagnet }: { leadMagnet: boolean },
  text: BlocksText = englishBlocksText(),
): BuyOptionCopy {
  const { t } = text;
  const price = planAmount(plan, text.locale);
  if (source === "community") {
    const free = plan.type === "free";
    return {
      price: free ? t("free") : price,
      unit: unitFor(plan, text),
      detail:
        plan.description ||
        (plan.includesAllProducts
          ? t("comesWithCommunityAndEveryProduct")
          : t("comesWithCommunity")),
      cta: t("joinCommunity"),
      finePrint: free ? t("freeToJoin") : paymentTerms(plan, price, text),
    };
  }
  switch (plan.type) {
    case "free":
      return leadMagnet
        ? {
            price: t("free"),
            unit: "",
            detail: plan.description || t("weEmailItToYou"),
            cta: t("getForFree"),
            finePrint: t("leadMagnetFinePrint"),
          }
        : {
            price: t("free"),
            unit: "",
            detail: plan.description || t("fullAccessNoCard"),
            cta: t("getForFree"),
            finePrint: t("noCardNeeded"),
          };
    case "onetime":
      return {
        price,
        unit: "",
        detail: plan.description || t("payOnceYoursToKeep"),
        cta: t("buyNow"),
        finePrint: paymentTerms(plan, price, text),
      };
    case "emi":
      return {
        price,
        unit: unitFor(plan, text),
        detail: plan.description || t("spreadTheCost"),
        cta: t("buyNow"),
        finePrint: paymentTerms(plan, price, text),
      };
    default:
      return {
        price,
        unit: unitFor(plan, text),
        detail: plan.description || t("cancelAnyTime"),
        cta: t("buyNow"),
        finePrint: paymentTerms(plan, price, text),
      };
  }
}

function unitFor(plan: CourseLitPlan, { t }: BlocksText) {
  if (plan.type === "subscription") {
    return plan.billingInterval === "year" ? t("unitPerYear") : t("unitPerMonth");
  }
  if (plan.type === "emi") return t("unitInstallments", { count: plan.installmentCount ?? 0 });
  return "";
}

/** What the plan charges, with the secure-checkout note, as one sentence. */
function paymentTerms(plan: CourseLitPlan, price: string, { t }: BlocksText) {
  if (plan.type === "subscription") {
    return t("subscriptionTermsSecure", {
      price,
      interval: plan.billingInterval === "year" ? "year" : "month",
    });
  }
  if (plan.type === "emi") {
    return t("installmentTermsSecure", { price, count: plan.installmentCount ?? 0 });
  }
  return t("oneTimeTermsSecure", { price });
}
