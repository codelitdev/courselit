"use client";

import { useState } from "react";
import { useTranslations } from "use-intl";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  LearnerButton,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";

/**
 * The page a newsletter confirmation email links to. It confirms only when
 * the button is pressed: email security scanners open links too.
 */
export function PublicNewsletterConfirm({ token }: { token: string }) {
  const schoolId = useSchoolId();
  const t = useTranslations("blocks.newsletterConfirm");
  const [state, setState] = useState<"idle" | "confirming" | "confirmed">("idle");
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setState("confirming");
    setError(null);
    try {
      const response = await fetch(publicApiPath(schoolId, "/newsletter/confirm"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (response.ok) {
        setState("confirmed");
        return;
      }
      setError(response.status === 400 ? t("invalid") : t("failed"));
    } catch {
      setError(t("failed"));
    }
    setState("idle");
  }

  if (state === "confirmed") {
    return (
      <div className="flex flex-col gap-3">
        <LearnerHeader2>{t("doneTitle")}</LearnerHeader2>
        <LearnerText2 role="status">{t("done")}</LearnerText2>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-4">
      <LearnerHeader2>{t("title")}</LearnerHeader2>
      <LearnerText2>{t("prompt")}</LearnerText2>
      <LearnerButton
        type="button"
        disabled={state === "confirming"}
        onClick={() => void confirm()}
      >
        {state === "confirming" ? t("confirming") : t("button")}
      </LearnerButton>
      {error ? <LearnerText2 role="alert">{error}</LearnerText2> : null}
    </div>
  );
}
