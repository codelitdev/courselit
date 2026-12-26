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

/** What a visitor agrees to by claiming a lead magnet: the download by email
 * and the school's marketing emails. Names the school when it has a name. */
export function leadMagnetConsentNotice(
  schoolName: string | null | undefined,
  text: BlocksText = englishBlocksText(),
): string {
  const school = schoolName?.trim();
  return school
    ? text.t("leadMagnetConsent", { school })
    : text.t("leadMagnetConsentWithoutSchool");
}

/** The consent wording kept with a lead-magnet signup: the offer's title and
 * the notice the visitor saw under the button. */
export function leadMagnetConsentWording(
  title: string | null | undefined,
  notice: string,
) {
  return [title, notice]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" — ");
}

/** Wording for one way to buy, in the language of `text` (English by
 * default). Button captions match main: "Buy now" and "Get for free". */
/**
 * Whether the buy card names the only plan above its price. A plan called
 * "Free" above the price "Free" says the same thing twice (#1179).
 */
export function showsPlanName(planName: string, price: string): boolean {
  const name = planName.trim();
  return Boolean(name) && name.toLocaleLowerCase() !== price.trim().toLocaleLowerCase();
}

/**
 * The short points under a sales page's description, as text keys. A course
 * with a section still to unlock doesn't promise instant access.
 */
export function pitchPoints(input: {
  leadMagnet: boolean;
  isDownload: boolean;
  dripped: boolean;
}) {
  if (input.leadMagnet) return ["free", "sentToYourInbox"] as const;
  if (input.isDownload) return ["instantAccess", "yoursToKeep"] as const;
  return input.dripped
    ? (["learnAtYourOwnPace"] as const)
    : (["instantAccess", "learnAtYourOwnPace"] as const);
}

export function buyOptionCopy(
  { plan, source }: BuyOption,
  { leadMagnet, schoolName }: { leadMagnet: boolean; schoolName?: string | null },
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
            // Claiming it subscribes the visitor, so the small print says so.
            finePrint: leadMagnetConsentNotice(schoolName, text),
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
        // The trial shows on the plan itself, not only once it's picked (#1204).
        detail:
          plan.description ||
          (trialDays(plan)
            ? t("trialCancelAnyTime", { days: trialDays(plan) })
            : t("cancelAnyTime")),
        cta: trialDays(plan) ? t("startFreeTrial") : t("buyNow"),
        finePrint: paymentTerms(plan, price, text),
      };
  }
}

/** The free trial a subscription plan offers, in days, or 0 for none. */
function trialDays(plan: CourseLitPlan): number {
  return plan.type === "subscription" && plan.trialDays ? plan.trialDays : 0;
}

function unitFor(plan: CourseLitPlan, { t }: BlocksText) {
  if (plan.type === "subscription") {
    return plan.billingInterval === "year" ? t("unitPerYear") : t("unitPerMonth");
  }
  if (plan.type === "emi")
    return t("unitInstallments", { count: plan.installmentCount ?? 0 });
  return "";
}

/** What the plan charges, with the secure-checkout note, as one sentence. */
function paymentTerms(plan: CourseLitPlan, price: string, { t }: BlocksText) {
  const days = trialDays(plan);
  if (days) {
    return t("trialTermsSecure", {
      days,
      price,
      interval: plan.billingInterval === "year" ? "year" : "month",
    });
  }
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
