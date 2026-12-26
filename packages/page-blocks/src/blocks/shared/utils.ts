import type {
  PageData,
  ThemeStyle,
  WidgetDefaultSettings,
} from "@frontlit/page-builder/models";
import type { TextEditorContent } from "@frontlit/text-editor";
import { formatMoney } from "@courselit/api-contract/money";
import { type BlocksText, englishBlocksText } from "../../i18n";
import type {
  CourseLitHomeData,
  CourseLitHomeOffer,
  CourseLitPlan,
  CourseLitSalesPageData,
} from "./types";

export function salesData(pageData: PageData): CourseLitSalesPageData | null {
  const value = pageData.courseLitSalesData;
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<CourseLitSalesPageData>;
  if (candidate.resourceType === "product" && candidate.product) {
    return candidate as CourseLitSalesPageData;
  }
  if (candidate.resourceType === "community" && candidate.community) {
    return candidate as CourseLitSalesPageData;
  }
  return null;
}

export function sectionTheme(theme: ThemeStyle, settings: WidgetDefaultSettings) {
  const resolved = JSON.parse(JSON.stringify(theme)) as ThemeStyle;
  resolved.structure.page.width = settings.maxWidth || theme.structure.page.width;
  resolved.structure.section.padding.y =
    settings.verticalPadding || theme.structure.section.padding.y;
  return resolved;
}

export function descriptionContent(value: string): TextEditorContent | null {
  if (!value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as TextEditorContent;
    if (parsed.type === "doc" && Array.isArray(parsed.content)) return parsed;
  } catch {
    // Older descriptions may be plain text.
  }
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

/** A plan's amount as money in `locale`'s number format, without cents when
 * it is a whole number. */
export function planAmount(plan: CourseLitPlan, locale?: string) {
  return formatMoney(plan.amountMinor, plan.currency, { compact: true, locale });
}

/** A plan's price with its terms, in English: for the Markdown agents read. */
export function planPrice(plan: CourseLitPlan | undefined) {
  if (!plan) return null;
  if (plan.type === "free") return "Free";
  const amount = formatMoney(plan.amountMinor, plan.currency, { locale: "en" });
  if (plan.type === "subscription" && plan.billingInterval) {
    return `${amount} / ${plan.billingInterval}`;
  }
  if (plan.type === "emi" && plan.installmentCount) {
    return `${amount} × ${plan.installmentCount}`;
  }
  return amount;
}

/** School public id the storefront put on `pageData`; absent in the admin
 * page editor, where public storefront APIs are not available. */
export function pageSchoolId(pageData: PageData): string | null {
  const value = pageData.schoolId;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Browser path of a school's public API route, e.g.
 * `publicApiPath(pageData, "/checkout-sessions")` ->
 * `/api/v1/public/<schoolId>/checkout-sessions`. Returns null when the page
 * is not rendered by the storefront (no `pageData.schoolId`).
 */
export function publicApiPath(pageData: PageData, suffix: string): string | null {
  const schoolId = pageSchoolId(pageData);
  return schoolId ? `/api/v1/public/${encodeURIComponent(schoolId)}${suffix}` : null;
}

export function homeData(pageData: PageData): CourseLitHomeData | null {
  const value = pageData.courseLitHome as Partial<CourseLitHomeData> | undefined;
  if (!value || !Array.isArray(value.offers)) return null;
  return value as CourseLitHomeData;
}

export function offerPriceLabel(
  offer: CourseLitHomeOffer,
  { t, locale }: BlocksText = englishBlocksText(),
): string {
  if (offer.onSale === false) return t("notOnSale");
  if (!offer.priceMinor) return t("free");
  const price = formatMoney(offer.priceMinor, offer.currency, { locale });
  if (offer.planType === "subscription" && offer.billingInterval) {
    return `${price} ${t(offer.billingInterval === "year" ? "unitPerYear" : "unitPerMonth")}`;
  }
  if (offer.planType === "emi" && offer.installmentCount) {
    return `${price} ${t("unitInstallments", { count: offer.installmentCount })}`;
  }
  return price;
}

export function offerHref(offer: CourseLitHomeOffer): string {
  return `/p/${encodeURIComponent(offer.slug || offer.id)}`;
}

export function offerKindLabel(
  offer: CourseLitHomeOffer,
  { t }: BlocksText = englishBlocksText(),
): string {
  return offer.kind === "course"
    ? t("course")
    : offer.kind === "community"
      ? t("community")
      : t("digitalDownload");
}
