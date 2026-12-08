"use client";

import { Caption, PageCard, PageCardContent, Text2 } from "@frontlit/page-builder/primitives";
import { useTranslations } from "use-intl";
import { usePriceText } from "@/components/use-price-text";
import {
  LearnerBadge,
  LearnerCardImage,
  LearnerCheckbox,
  LearnerLabel,
} from "@/components/themed-page-builder";
import {
  type CheckoutOrderBump as OrderBumpOffer,
  orderBumpHeadline,
  orderBumpOnSpecial,
} from "@/lib/checkout-order-bump";
import { formatPrice } from "@/lib/price";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

/**
 * The add-on offer on the checkout page: a box to tick, the creator's pitch,
 * and the price. Ticking and unticking are done by the parent, which owns the
 * checkout session and gets the new total from the API.
 */
export function CheckoutOrderBump({
  bump,
  currency,
  busy,
  disabled,
  error,
  onToggle,
}: {
  bump: OrderBumpOffer;
  currency: string;
  busy: boolean;
  disabled?: boolean;
  error: string | null;
  onToggle: (selected: boolean) => void;
}) {
  const theme = useSchoolThemeStyle();
  const t = useTranslations("checkout.orderBump");
  const priceText = usePriceText();
  const special = orderBumpOnSpecial(bump);
  const image = bump.product.featuredImage;
  const id = `checkout-order-bump-${bump.id}`;
  return (
    <PageCard
      theme={theme}
      className={`border-dashed ${bump.selected ? "border-primary ring-1 ring-primary" : ""}`}
    >
      <PageCardContent theme={theme} className="flex items-start gap-3">
        <LearnerCheckbox
          id={id}
          checked={bump.selected}
          disabled={disabled || busy}
          aria-busy={busy}
          onCheckedChange={(checked) => onToggle(checked === true)}
          className="mt-1 shrink-0"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <LearnerLabel htmlFor={id} className="cursor-pointer font-semibold">
            {orderBumpHeadline(bump, (values) => t("defaultHeadline", values))}
          </LearnerLabel>
          <div className="flex items-start gap-3">
            {image ? (
              <LearnerCardImage
                theme={theme}
                src={image.thumbnailUrl ?? image.url}
                alt={image.alt || bump.product.title}
                className="size-12 shrink-0 border object-cover"
              />
            ) : null}
            <div className="flex min-w-0 flex-col gap-1">
              {bump.description ? (
                <Text2 theme={theme} className="text-muted-foreground">
                  {bump.description}
                </Text2>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {special ? (
                  <Caption theme={theme} className="text-muted-foreground line-through">
                    {formatPrice(bump.listAmountMinor, currency, { text: priceText })}
                  </Caption>
                ) : null}
                <Text2 theme={theme} component="span" className="font-semibold">
                  {formatPrice(bump.amountMinor, currency, { text: priceText })}
                </Text2>
                {special ? (
                  <LearnerBadge variant="secondary">{t("specialPrice")}</LearnerBadge>
                ) : null}
              </div>
            </div>
          </div>
          {error ? (
            <Text2 theme={theme} className="text-destructive">
              {error}
            </Text2>
          ) : null}
        </div>
      </PageCardContent>
    </PageCard>
  );
}
