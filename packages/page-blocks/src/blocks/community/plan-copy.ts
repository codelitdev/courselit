import { type BlocksText, englishBlocksText } from "../../i18n";
import type { CourseLitPlan } from "../shared/types";
import { planAmount } from "../shared/utils";

/** Price, its unit, a one-line summary and the join caption for a plan, in
 * the language of `text` (English by default). */
export function planCopy(
  plan: CourseLitPlan,
  needsApproval: boolean,
  text: BlocksText = englishBlocksText(),
) {
  const { t } = text;
  const price = planAmount(plan, text.locale);
  switch (plan.type) {
    case "free":
      return {
        price: t("free"),
        unit: "",
        detail: plan.description || t("noPaymentNeeded"),
        join: needsApproval ? t("requestToJoin") : t("joinForFree"),
        note: null,
      };
    case "onetime":
      return {
        price,
        unit: t("unitOneTime"),
        detail: plan.description || t("payOnceKeepAccess"),
        join: t("joinForPrice", { price }),
        note: t("onePaymentNoSubscription"),
      };
    case "emi": {
      const count = plan.installmentCount ?? 0;
      return {
        price,
        unit: t("unitPayments", { count }),
        detail: plan.description || t("spreadTheCost"),
        join: t("joinForPriceMonthly", { price }),
        note: t("installmentsNote", { count }),
      };
    }
    default: {
      const interval = plan.billingInterval === "year" ? "year" : "month";
      const days = plan.trialDays ?? 0;
      return {
        price,
        unit: interval === "year" ? t("unitPerYearLong") : t("unitPerMonthLong"),
        detail:
          plan.description ||
          (days ? t("trialCancelAnyTime", { days }) : t("cancelAnyTime")),
        join: days ? t("startFreeTrial") : t("joinForPricePerInterval", { price, interval }),
        note: days
          ? t("trialBilledNote", { days, interval })
          : t("billedNote", { interval }),
      };
    }
  }
}
