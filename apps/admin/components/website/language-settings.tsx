"use client";

import {
  LEARNER_LOCALE_LABELS,
  LEARNER_LOCALES,
  type LearnerLocale,
  resolveLearnerLocale,
} from "@courselit/learner-i18n/locales";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/codelit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";

type SchoolLanguage = { id: string; selected?: boolean; locale?: string };

/** The language learners see on the site and in emails (one per school). */
export function LanguageSettings() {
  const [schoolId, setSchoolId] = useState<string | null>(null);
  const [locale, setLocale] = useState<LearnerLocale>("en");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: SchoolLanguage[] }) => {
        const selected = body.items?.find((item) => item.selected) ?? body.items?.[0];
        if (!active || !selected) return;
        setSchoolId(selected.id);
        setLocale(resolveLearnerLocale(selected.locale));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function save(next: LearnerLocale) {
    if (!schoolId || saving || next === locale) return;
    const previous = locale;
    setSaving(true);
    setLocale(next);
    try {
      const response = await fetch(`/api/v1/schools/${encodeURIComponent(schoolId)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ locale: next }),
      });
      if (!response.ok) throw new Error();
      toast.success(
        `Your site will be in ${LEARNER_LOCALE_LABELS[next]} within a minute.`,
      );
    } catch {
      setLocale(previous);
      toast.error("Unable to save the language.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="w-full max-w-md space-y-1.5">
      <Label htmlFor="settings-language">Language</Label>
      <Select
        value={locale}
        disabled={!schoolId || saving}
        onValueChange={(value) => void save(resolveLearnerLocale(value))}
      >
        <SelectTrigger id="settings-language">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {LEARNER_LOCALES.map((value) => (
            <SelectItem key={value} value={value}>
              {LEARNER_LOCALE_LABELS[value]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-sm text-muted-foreground">
        The language learners see on your site and in emails. Your own content is not
        translated.
      </p>
    </div>
  );
}
