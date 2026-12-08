"use client";

import { useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerCard,
  LearnerCardContent,
  LearnerHeader2,
  LearnerSwitch,
  LearnerText2,
} from "@/components/themed-page-builder";
import { usePushNotifications } from "@/lib/pwa-client";

/**
 * Push notifications on this browser or installed app. Which activities push
 * follows the App column of the preferences; this turns the device on or off.
 * Hidden where push can't work at all.
 */
export function PushDeviceCard() {
  const t = useTranslations("account.notifications");
  const push = usePushNotifications(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  if (push.state === "loading" || push.state === "unsupported") return null;

  async function toggle(checked: boolean) {
    setBusy(true);
    setError(false);
    try {
      await (checked ? push.turnOn() : push.turnOff());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const note =
    push.state === "needs-install"
      ? t("pushIosInstall")
      : push.state === "denied"
        ? t("pushBlocked")
        : t("pushBody");
  return (
    <LearnerCard aria-labelledby="push-device-title">
      <LearnerCardContent className="grid gap-4">
        <LearnerHeader2 id="push-device-title">{t("pushTitle")}</LearnerHeader2>
        <div className="flex items-center justify-between gap-4">
          <LearnerText2>{t("pushLabel")}</LearnerText2>
          <LearnerSwitch
            aria-label={t("pushLabel")}
            checked={push.state === "on"}
            disabled={busy || push.state === "needs-install" || push.state === "denied"}
            onCheckedChange={(checked) => void toggle(checked)}
          />
        </div>
        <LearnerText2 className="text-muted-foreground">{note}</LearnerText2>
        {error ? (
          <LearnerText2 className="text-destructive" role="alert">
            {t("pushError")}
          </LearnerText2>
        ) : null}
      </LearnerCardContent>
    </LearnerCard>
  );
}
