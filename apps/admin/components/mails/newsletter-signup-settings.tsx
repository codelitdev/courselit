"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/codelit/switch";

const LABEL = "Double opt-in";

/** Marketing → Settings: how the website's newsletter signup forms subscribe
 * people. */
export function NewsletterSignupSettings({ schoolId }: { schoolId: string | null }) {
  const [doubleOptIn, setDoubleOptIn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    void fetch("/api/v1/school/mails/newsletter-signup", {
      credentials: "include",
      cache: "no-store",
      headers: { "x-school-id": schoolId },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { doubleOptIn?: boolean } | null) => {
        if (active) setDoubleOptIn(body?.doubleOptIn === true);
      })
      .catch(() => {
        if (active) setDoubleOptIn(false);
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  async function save(value: boolean) {
    if (!schoolId || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/school/mails/newsletter-signup", {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ doubleOptIn: value }),
      });
      const body = (await response.json().catch(() => null)) as {
        doubleOptIn?: boolean;
        message?: string;
      } | null;
      if (!response.ok || !body) {
        throw new Error(body?.message || "Unable to save the setting.");
      }
      setDoubleOptIn(body.doubleOptIn === true);
      toast.success(
        body.doubleOptIn
          ? "New subscribers will confirm their email first."
          : "New subscribers are added straight away.",
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save the setting.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 pt-4">
      <Card>
        <CardContent className="flex items-start justify-between gap-4 p-6">
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium leading-none">{LABEL}</p>
            <p className="text-sm text-muted-foreground">
              People who sign up through a newsletter form on your website get an email
              with a confirmation link, and are subscribed only after they click it. This
              keeps mistyped and fake addresses off your list. The link is valid for three
              days.
            </p>
          </div>
          <Switch
            className="shrink-0"
            checked={doubleOptIn === true}
            disabled={!schoolId || doubleOptIn === null || saving}
            onCheckedChange={(value) => void save(value)}
            aria-label={LABEL}
          />
        </CardContent>
      </Card>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
