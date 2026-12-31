"use client";

import { ENGLISH_PRICE_TEXT, formatPlanPrice, type PriceText } from "@/lib/price";
import { IntentPrefetchLink } from "@/components/intent-prefetch-link";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { usePriceText } from "@/components/use-price-text";
import type { MediaRef } from "@courselit/api-contract";
import { ImagePlaceholder } from "@/components/image-placeholder";
import {
  LearnerBadge,
  LearnerCaption,
  LearnerCard,
  LearnerCardContent,
  LearnerCardImage,
  LearnerHeader4,
} from "@/components/themed-page-builder";

type CatalogImage = MediaRef | null;

/** How a catalog price is billed; unset for offers that don't say. */
export type CatalogBilling = {
  planType?: string | null;
  billingInterval?: string | null;
  installmentCount?: number | null;
};

/** A catalog price; no price at all means free access. A product with no plan
 * a visitor can buy says so instead, as its sales page does. */
export function formatCatalogPrice(
  priceMinor: number | null,
  currency: string,
  {
    text = ENGLISH_PRICE_TEXT,
    freeAccess = "Free access",
    onSale = true,
    notOnSale = "Not on sale yet",
    billing = {},
  }: {
    text?: PriceText;
    freeAccess?: string;
    onSale?: boolean;
    notOnSale?: string;
    billing?: CatalogBilling;
  } = {},
): string {
  if (!onSale) return notOnSale;
  if (priceMinor === null) return freeAccess;
  return formatPlanPrice(
    {
      amountMinor: priceMinor,
      currency,
      type: billing.planType ?? undefined,
      billingInterval: billing.billingInterval,
      installmentCount: billing.installmentCount,
    },
    { text },
  );
}

export function PublicCatalogCard({
  href,
  title,
  image,
  priceMinor,
  onSale = true,
  billing,
  currency,
  meta,
}: {
  href: string;
  title: string;
  image: CatalogImage;
  priceMinor: number | null;
  /** False when nothing can be bought; leave unset for offers that don't say. */
  onSale?: boolean;
  billing?: CatalogBilling;
  currency: string;
  meta: ReactNode;
}) {
  const t = useTranslations("catalog");
  const priceText = usePriceText();
  return (
    <IntentPrefetchLink href={href} className="group block h-full">
      <LearnerCard
        isLink
        className="h-full overflow-hidden transition-transform group-hover:-translate-y-1"
      >
        {image?.thumbnailUrl || image?.url ? (
          <LearnerCardImage
            src={(image.thumbnailUrl ?? image.url)!}
            alt={image.alt || title}
            className="aspect-[16/9] w-full object-cover"
          />
        ) : (
          <ImagePlaceholder className="aspect-[16/9] w-full" />
        )}
        <LearnerCardContent className="flex h-full flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <LearnerHeader4 className="min-w-0">{title}</LearnerHeader4>
            <LearnerBadge variant="secondary" className="shrink-0 whitespace-nowrap">
              {formatCatalogPrice(priceMinor, currency, {
                text: priceText,
                freeAccess: t("freeAccess"),
                onSale,
                notOnSale: t("notOnSale"),
                billing,
              })}
            </LearnerBadge>
          </div>
          <LearnerCaption>{meta}</LearnerCaption>
        </LearnerCardContent>
      </LearnerCard>
    </IntentPrefetchLink>
  );
}
