"use client";

import type { MarketingPreference } from "@courselit/api-contract";
import { MARKETING_PREFERENCE_WORDING } from "@courselit/api-contract/marketing-preference";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/codelit/button";
import { Label } from "@/components/ui/codelit/label";
import { Switch } from "@/components/ui/codelit/switch";
import {
  fetchMarketingPreference,
  MARKETING_BLOCKED_MESSAGE,
  saveMarketingPreference,
} from "@/lib/marketing-preference";

/** The signed-in person's choice about CourseLit's product news. */
function useMarketingPreference() {
  const [preference, setPreference] = useState<MarketingPreference | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchMarketingPreference().then((loaded) => {
      if (active) setPreference(loaded);
    });
    return () => {
      active = false;
    };
  }, []);

  async function save(subscribed: boolean) {
    setSaving(true);
    try {
      const saved = await saveMarketingPreference(subscribed);
      setPreference(saved);
      if (subscribed && !saved.subscribed) toast.error(MARKETING_BLOCKED_MESSAGE);
      else if (subscribed) toast.success("You'll get CourseLit news and tips.");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return { preference: preference?.available ? preference : null, saving, save };
}

export function MarketingPreferenceQuestion({
  saving,
  onAnswer,
}: {
  saving: boolean;
  onAnswer: (subscribed: boolean) => void;
}) {
  return (
    <Card className="relative flex flex-row flex-wrap items-center gap-4 p-5 pr-14">
      <div className="min-w-0 flex-1 basis-64 space-y-1">
        <h2 className="text-base font-semibold">Hear what's new in CourseLit</h2>
        <p className="text-sm text-muted-foreground">{MARKETING_PREFERENCE_WORDING}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={saving} onClick={() => onAnswer(false)}>
          No thanks
        </Button>
        <Button disabled={saving} onClick={() => onAnswer(true)}>
          Yes, keep me posted
        </Button>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="absolute right-2 top-2 size-8 p-0"
        aria-label="Close and don't send me news"
        disabled={saving}
        onClick={() => onAnswer(false)}
      >
        <X aria-hidden className="size-4" />
      </Button>
    </Card>
  );
}

/** Asks once, on the Overview page, whoever hasn't answered yet. */
export function MarketingPreferenceCard() {
  const { preference, saving, save } = useMarketingPreference();
  if (!preference || preference.answered) return null;
  return (
    <MarketingPreferenceQuestion
      saving={saving}
      onAnswer={(answer) => void save(answer)}
    />
  );
}

/** The switch in account settings. */
export function MarketingPreferenceSetting() {
  const { preference, saving, save } = useMarketingPreference();
  if (!preference) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Email from CourseLit</CardTitle>
        <CardDescription>
          Emails about your account, such as sign-in codes and receipts, are always
          sent.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="account-news">News and tips</Label>
          <p className="text-xs text-muted-foreground">
            {MARKETING_PREFERENCE_WORDING}
          </p>
        </div>
        <Switch
          id="account-news"
          checked={preference.subscribed}
          disabled={saving}
          onCheckedChange={(subscribed) => void save(subscribed)}
        />
      </CardContent>
    </Card>
  );
}
