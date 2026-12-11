"use client";

import type { learnerNotificationSettingsSchema } from "@courselit/api-contract";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import type { z } from "zod";
import { requestJson } from "@/components/communities/learner-community";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  LearnerCard,
  LearnerCardContent,
  LearnerHeader2,
  LearnerLabel,
  LearnerRadioGroup,
  LearnerRadioGroupItem,
  LearnerText2,
} from "@/components/themed-page-builder";
import { useLearnerErrorMessage } from "@/lib/learner-errors";

type NotificationSettings = z.infer<typeof learnerNotificationSettingsSchema>;
type EmailDelivery = NotificationSettings["emailDelivery"];

const SETTINGS_PATH = "/api/v1/learner/notification-settings";

const deliveryOptions = [
  { value: "instant", label: "emailDeliveryInstant", hint: "emailDeliveryInstantHint" },
  { value: "daily", label: "emailDeliveryDaily", hint: "emailDeliveryDailyHint" },
] as const satisfies ReadonlyArray<{
  value: EmailDelivery;
  label: string;
  hint: string;
}>;

/**
 * Whether community emails arrive one per activity or as one daily digest.
 * The Email column of the preferences still decides which activities are
 * emailed at all.
 */
export function EmailDeliveryCard() {
  const t = useTranslations("account.notifications");
  const errorText = useLearnerErrorMessage();
  const [delivery, setDelivery] = useState<EmailDelivery | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void requestJson<NotificationSettings>(SETTINGS_PATH)
      .then((body) => {
        if (active) setDelivery(body.emailDelivery);
      })
      .catch((caught) => {
        if (active) setError(errorText(caught, t("loadError")));
      });
    return () => {
      active = false;
    };
  }, [t]);

  async function choose(next: EmailDelivery) {
    if (saving || next === delivery) return;
    const previous = delivery;
    setDelivery(next);
    setSaving(true);
    setError(null);
    try {
      const saved = await requestJson<NotificationSettings>(SETTINGS_PATH, {
        method: "PATCH",
        body: JSON.stringify({ emailDelivery: next }),
      });
      setDelivery(saved.emailDelivery);
    } catch (caught) {
      setDelivery(previous);
      setError(errorText(caught, t("saveError")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <LearnerCard aria-labelledby="email-delivery-title">
      <LearnerCardContent className="grid gap-4">
        <LearnerHeader2 id="email-delivery-title">
          {t("emailDeliveryTitle")}
        </LearnerHeader2>
        <LearnerText2 className="text-muted-foreground">
          {t("emailDeliveryBody")}
        </LearnerText2>
        {delivery === null && !error ? (
          <CourseLitLoading label={t("loadingPreferences")} />
        ) : null}
        {delivery !== null ? (
          <LearnerRadioGroup
            aria-labelledby="email-delivery-title"
            className="grid gap-3"
            disabled={saving}
            value={delivery}
            onValueChange={(value) => void choose(value as EmailDelivery)}
          >
            {deliveryOptions.map((option) => {
              const inputId = `email-delivery-${option.value}`;
              return (
                <div className="flex items-start gap-3" key={option.value}>
                  <LearnerRadioGroupItem
                    aria-describedby={`${inputId}-hint`}
                    className="mt-1"
                    id={inputId}
                    value={option.value}
                  />
                  <div className="grid gap-1">
                    <LearnerLabel htmlFor={inputId}>{t(option.label)}</LearnerLabel>
                    <LearnerText2
                      className="text-muted-foreground"
                      id={`${inputId}-hint`}
                    >
                      {t(option.hint)}
                    </LearnerText2>
                  </div>
                </div>
              );
            })}
          </LearnerRadioGroup>
        ) : null}
        {error ? (
          <LearnerText2 className="text-destructive" role="alert">
            {error}
          </LearnerText2>
        ) : null}
      </LearnerCardContent>
    </LearnerCard>
  );
}
