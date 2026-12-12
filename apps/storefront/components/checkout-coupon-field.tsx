"use client";

import { Caption, Text2 } from "@frontlit/page-builder/primitives";
import { type FormEvent, useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton,
  LearnerInput,
  LearnerLabel,
} from "@/components/themed-page-builder";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

/**
 * The discount code box in the order summary: a field to type a code, or the
 * applied code with a way to remove it. Applying and removing are done by the
 * parent, which owns the checkout session.
 */
export function CheckoutCouponField({
  appliedCode,
  busy,
  error,
  disabled,
  onApply,
  onRemove,
}: {
  appliedCode: string | null;
  busy: boolean;
  error: string | null;
  disabled?: boolean;
  onApply: (code: string) => void;
  onRemove: () => void;
}) {
  const theme = useSchoolThemeStyle();
  const t = useTranslations("checkout.coupon");
  const [code, setCode] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = code.trim();
    if (trimmed) onApply(trimmed);
  }

  if (appliedCode) {
    return (
      <div className="flex items-center justify-between gap-3">
        <Text2 theme={theme} component="span">
          {t.rich("applied", {
            code: appliedCode,
            b: (chunks) => <strong>{chunks}</strong>,
          })}
        </Text2>
        <LearnerButton
          type="button"
          variant="link"
          onClick={onRemove}
          disabled={busy || disabled}
        >
          {t("remove")}
        </LearnerButton>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={submit} className="flex flex-col gap-2">
      <LearnerLabel htmlFor="checkout-coupon">{t("label")}</LearnerLabel>
      <div className="flex gap-2">
        <LearnerInput
          id="checkout-coupon"
          name="coupon"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={40}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder={t("placeholder")}
          disabled={busy || disabled}
          error={Boolean(error)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "checkout-coupon-error" : undefined}
        />
        <LearnerButton
          type="submit"
          variant="secondary"
          disabled={busy || disabled || !code.trim()}
        >
          {busy ? t("applying") : t("apply")}
        </LearnerButton>
      </div>
      {error ? (
        <Caption
          theme={theme}
          id="checkout-coupon-error"
          className="text-destructive"
          role="alert"
        >
          {error}
        </Caption>
      ) : null}
    </form>
  );
}
