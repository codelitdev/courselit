"use client";

import { useLocale, useTranslations } from "use-intl";
import { type PriceText, priceTextFor } from "@/lib/price";

/** Price words and number format in the school's language, for client components. */
export function usePriceText(): PriceText {
  const locale = useLocale();
  const t = useTranslations();
  return priceTextFor(locale, t);
}
