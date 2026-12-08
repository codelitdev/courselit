"use client";

import { BellRing, Download, Share } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader3,
  LearnerText2,
} from "@/components/themed-page-builder";
import { promptInstall, useInstallState, usePushNotifications } from "@/lib/pwa-client";
import { useSchoolBrand } from "@/lib/school-theme-context";
import { siteTitle } from "@/lib/site-branding";

const DISMISSED_KEY = "courselit:app-prompt-dismissed";
/** A dismissed prompt comes back after this long. */
const DISMISS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

function readDismissed(): boolean {
  try {
    const at = Number(window.localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < DISMISS_FOR_MS;
  } catch {
    return false;
  }
}

/**
 * On the learner's dashboard: offers installing the school's app, then
 * turning on notifications, so learners come back when something happens.
 * One card at a time; "Not now" hides it for a month on this browser.
 */
export function LearnerAppPrompt() {
  const t = useTranslations("dashboard.app");
  const brand = useSchoolBrand();
  const install = useInstallState();
  const [dismissed, setDismissed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const push = usePushNotifications(true);

  useEffect(() => {
    setDismissed(readDismissed());
  }, []);

  function dismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {}
  }

  if (dismissed) return null;

  const offerInstall = install === "prompt" || install === "ios";
  const offerPush = !offerInstall && push.state === "off";
  if (!offerInstall && !offerPush) return null;

  async function act() {
    setBusy(true);
    setError(false);
    try {
      if (install === "prompt") await promptInstall();
      else await push.turnOn();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const Icon = offerInstall ? (install === "ios" ? Share : Download) : BellRing;
  return (
    <LearnerCard aria-labelledby="learner-app-prompt-title">
      <LearnerCardContent className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <Icon aria-hidden className="size-6 shrink-0 text-primary" />
        <div className="grid flex-1 gap-1">
          <LearnerHeader3 id="learner-app-prompt-title">
            {offerInstall
              ? t("installTitle", {
                  school: siteTitle({ title: brand.title, logo: null }),
                })
              : t("notifyTitle")}
          </LearnerHeader3>
          <LearnerText2 className="text-muted-foreground">
            {offerInstall
              ? install === "ios"
                ? t("iosInstall")
                : t("installBody")
              : t("notifyBody")}
          </LearnerText2>
          {error ? (
            <LearnerText2 className="text-destructive" role="alert">
              {t("error")}
            </LearnerText2>
          ) : null}
        </div>
        <div className="flex gap-2">
          <LearnerButton variant="ghost" onClick={dismiss}>
            {t("dismiss")}
          </LearnerButton>
          {install === "ios" ? null : (
            <LearnerButton onClick={() => void act()} disabled={busy}>
              {offerInstall ? t("install") : t("notifyEnable")}
            </LearnerButton>
          )}
        </div>
      </LearnerCardContent>
    </LearnerCard>
  );
}
