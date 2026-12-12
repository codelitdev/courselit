"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { type FormEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { useAuthText } from "@/components/auth/use-auth-text";
import { CourseLitLoadingIcon } from "@/components/course-lit-loader";
import {
  LearnerButton,
  LearnerInput,
  LearnerLabel,
  LearnerText2,
} from "@/components/themed-page-builder";
import { saveLearnerName } from "@/lib/learner-sign-in";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

/**
 * Asks a learner who just signed in for the first time what to call them.
 * Until then their name is the start of their email address. Skipping keeps
 * that; they can change it later on their profile.
 */
export function LearnerNameStep({ onDone }: { onDone: () => void }) {
  const theme = useSchoolThemeStyle();
  const t = useTranslations("auth.nameStep");
  const authText = useAuthText();
  const tCommon = useTranslations("common");
  const errorText = useLearnerErrorMessage();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    setError(null);
    try {
      await saveLearnerName(trimmed, authText);
      onDone();
    } catch (caught) {
      setError(errorText(caught, t("saveFailed")));
      setSaving(false);
    }
  }

  return (
    <form method="post" onSubmit={save} className="flex flex-col gap-3">
      <LearnerText2>{t("prompt")}</LearnerText2>
      <LearnerLabel theme={theme} htmlFor="learner-name" className="sr-only">
        {t("label")}
      </LearnerLabel>
      <LearnerInput
        theme={theme}
        id="learner-name"
        name="name"
        autoComplete="name"
        maxLength={200}
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={t("placeholder")}
        autoFocus
        required
      />
      {error ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error}
        </LearnerText2>
      ) : null}
      <LearnerButton type="submit" disabled={saving || !name.trim()}>
        {saving ? <CourseLitLoadingIcon size={14} /> : tCommon("continue")}
      </LearnerButton>
      <LearnerButton
        type="button"
        variant="link"
        size="sm"
        disabled={saving}
        onClick={onDone}
      >
        {t("skip")}
      </LearnerButton>
    </form>
  );
}
