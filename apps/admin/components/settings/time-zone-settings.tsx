"use client";

import { type FormEvent, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/codelit/button";
import { Label } from "@/components/ui/codelit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { browserTimeZone, scheduleTimeZone, timeZoneOptions } from "@/lib/events";
import { SettingsCardLoading } from "@/components/settings/settings-card";

/**
 * What the picker starts on: the saved zone, or (before one is saved) the
 * browser's as a suggestion the admin still has to save.
 */
export function initialTimeZoneChoice(
  saved: string | null | undefined,
  browserZone: string,
): { value: string; suggested: boolean } {
  const value = scheduleTimeZone(saved, browserZone);
  return { value, suggested: !saved || value !== saved };
}

/**
 * The school's time zone: new events and scheduled community posts start in
 * it, and each can still pick another.
 */
export function TimeZoneSettings({ schoolId }: { schoolId: string | null }) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const [saving, setSaving] = useState(false);
  const zones = useMemo(() => timeZoneOptions(value), [value]);

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: Array<{ id: string; timeZone?: string | null }> }) => {
        if (!active) return;
        const school = body.items?.find((item) => item.id === schoolId);
        const savedZone = school?.timeZone ?? null;
        setSaved(savedZone);
        const choice = initialTimeZoneChoice(savedZone, browserTimeZone());
        setValue(choice.value);
        setSuggested(choice.suggested);
        setLoaded(true);
      })
      .catch(() => {
        // Show the form with the browser's time zone; saving still works.
        if (!active) return;
        const choice = initialTimeZoneChoice(null, browserTimeZone());
        setValue(choice.value);
        setSuggested(choice.suggested);
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!schoolId || saving || !value) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/v1/schools/${encodeURIComponent(schoolId)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ timeZone: value }),
      });
      const body = (await response.json().catch(() => null)) as {
        timeZone?: string | null;
      } | null;
      if (!response.ok) throw new Error("Unable to save the time zone.");
      const zone = body?.timeZone ?? value;
      setSaved(zone);
      setValue(zone);
      setSuggested(false);
      toast.success("Time zone saved.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Unable to save the time zone.");
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) return <SettingsCardLoading label="Loading the time zone…" />;

  return (
    <form className="w-full space-y-4" onSubmit={(event) => void save(event)}>
      <div className="space-y-1.5">
        <Label htmlFor="school-time-zone">Time zone</Label>
        <Select value={value} onValueChange={setValue}>
          <SelectTrigger id="school-time-zone" aria-describedby="school-time-zone-help">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {zones.map((zone) => (
              <SelectItem key={zone} value={zone}>
                {zone.replace(/_/g, " ")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id="school-time-zone-help" className="text-sm text-muted-foreground">
          New events and scheduled community posts start in this time zone. You can
          still pick another for each one.
        </p>
        {loaded && suggested ? (
          <p className="text-sm text-muted-foreground" role="status">
            Not set yet. We picked your browser&apos;s time zone; save to use it.
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={!schoolId || !loaded || saving || (value === saved && !suggested)}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
