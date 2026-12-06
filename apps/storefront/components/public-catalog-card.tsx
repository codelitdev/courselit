"use client";

import { ENGLISH_PRICE_TEXT, formatPrice, type PriceText } from "@/lib/price";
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

/** A catalog price; no price at all means free access. */
export function formatCatalogPrice(
  priceMinor: number | null,
  currency: string,
  { text = ENGLISH_PRICE_TEXT, freeAccess = "Free access" }: {
    text?: PriceText;
    freeAccess?: string;
  } = {},
): string {
  if (priceMinor === null) return freeAccess;
  return formatPrice(priceMinor, currency, { text });
}

export function PublicCatalogCard({
  href,
  title,
  image,
  priceMinor,
  currency,
  meta,
}: {
  href: string;
  title: string;
  image: CatalogImage;
  priceMinor: number | null;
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
            <LearnerHeader4>{title}</LearnerHeader4>
            <LearnerBadge variant="secondary">
              {formatCatalogPrice(priceMinor, currency, {
                text: priceText,
                freeAccess: t("freeAccess"),
              })}
            </LearnerBadge>
          </div>
          <LearnerCaption>{meta}</LearnerCaption>
        </LearnerCardContent>
      </LearnerCard>
    </IntentPrefetchLink>
  );
}
