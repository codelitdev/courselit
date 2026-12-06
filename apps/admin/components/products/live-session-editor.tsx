"use client";

import {
  LIVE_SESSION_DURATION,
  liveSessionPhase,
  liveSessionStart,
  liveSessionUrl,
} from "@courselit/lesson-content";
import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { toDatetimeLocal } from "@/lib/product-publishing";

export type LiveSessionAttrs = {
  startsAt: string | null;
  duration: number;
  url: string | null;
};

export function liveSessionAttrs(attrs: Record<string, unknown>): LiveSessionAttrs {
  const start = liveSessionStart(attrs.startsAt);
  return {
    startsAt: start ? start.toISOString() : null,
    duration:
      typeof attrs.duration === "number"
        ? attrs.duration
        : LIVE_SESSION_DURATION.default,
    url: typeof attrs.url === "string" && attrs.url ? attrs.url : null,
  };
}

/** The viewer's time zone, e.g. "Asia/Kolkata", for the hint under the time. */
function viewerTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}

/**
 * The Live session form: start time in the author's own time zone (stored in
 * UTC), length in minutes and the meeting link. A value reaches the block
 * only once it is valid, so autosave never sends a half-typed link.
 */
export function LiveSessionEditor({
  attrs,
  update,
  disabled = false,
}: {
  attrs: LiveSessionAttrs;
  update: (attrs: Partial<LiveSessionAttrs>) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [url, setUrl] = useState(attrs.url ?? "");
  const [duration, setDuration] = useState(String(attrs.duration));
  // The typed time, kept apart from the block: while one part (a day of "0")
  // is half typed the input reports "", and saving that would clear the input.
  const [at, setAt] = useState(toDatetimeLocal(attrs.startsAt));
  const [timeZone, setTimeZone] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setTimeZone(viewerTimeZone());
    setMounted(true);
  }, []);
  // Changes from elsewhere (undo, a reload) replace what is typed here.
  useEffect(() => setAt(toDatetimeLocal(attrs.startsAt)), [attrs.startsAt]);
  useEffect(() => setUrl(attrs.url ?? ""), [attrs.url]);
  useEffect(() => setDuration(String(attrs.duration)), [attrs.duration]);

  // Past times stay allowed (an old lesson must still save), but say so: a
  // wrong day or year is easy to pick. Checked after mount, on the author's clock.
  const start = mounted ? liveSessionStart(attrs.startsAt) : null;
  const ended =
    start !== null && liveSessionPhase(start, attrs.duration, new Date()) === "ended";
  const urlInvalid = Boolean(url.trim()) && !liveSessionUrl(url.trim());
  const minutes = Number(duration);
  const durationInvalid =
    !Number.isInteger(minutes) ||
    minutes < LIVE_SESSION_DURATION.min ||
    minutes > LIVE_SESSION_DURATION.max;

  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-at`}>Starts at</Label>
        <Input
          id={`${id}-at`}
          type="datetime-local"
          value={at}
          disabled={disabled}
          onChange={(event) => {
            const value = event.target.value;
            setAt(value);
            const date = value ? new Date(value) : null;
            if (date && !Number.isNaN(date.getTime())) {
              update({ startsAt: date.toISOString() });
            }
          }}
          // Leaving the input cleared, or half typed, removes the time.
          onBlur={(event) => {
            if (!event.target.value && attrs.startsAt) update({ startsAt: null });
          }}
        />
        {/* m-0! on every hint: the editor spaces every paragraph, even inside a block. */}
        <p className="m-0! text-xs text-muted-foreground">
          {timeZone ? `In your time zone (${timeZone}). ` : null}
          Learners see it in theirs.
        </p>
        {ended ? (
          <p role="status" className="m-0! text-xs text-amber-700 dark:text-amber-400">
            This time has passed. Learners will see the session as ended.
          </p>
        ) : null}
      </div>
      <div className="grid content-start gap-1.5">
        <Label htmlFor={`${id}-duration`}>Minutes</Label>
        <Input
          id={`${id}-duration`}
          type="number"
          inputMode="numeric"
          min={LIVE_SESSION_DURATION.min}
          max={LIVE_SESSION_DURATION.max}
          step={5}
          value={duration}
          disabled={disabled}
          aria-invalid={durationInvalid}
          onChange={(event) => {
            setDuration(event.target.value);
            const next = Number(event.target.value);
            if (
              Number.isInteger(next) &&
              next >= LIVE_SESSION_DURATION.min &&
              next <= LIVE_SESSION_DURATION.max
            ) {
              update({ duration: next });
            }
          }}
        />
        {durationInvalid ? (
          <p className="m-0! text-xs text-destructive">
            {LIVE_SESSION_DURATION.min}–{LIVE_SESSION_DURATION.max} minutes.
          </p>
        ) : null}
      </div>
      <div className="grid gap-1.5 sm:col-span-2">
        <Label htmlFor={`${id}-url`}>Meeting link</Label>
        <Input
          id={`${id}-url`}
          type="url"
          inputMode="url"
          placeholder="https://zoom.us/j/…"
          value={url}
          disabled={disabled}
          aria-invalid={urlInvalid}
          onChange={(event) => {
            setUrl(event.target.value);
            const value = event.target.value.trim();
            if (!value) update({ url: null });
            else if (liveSessionUrl(value)) update({ url: value });
          }}
        />
        <p
          className={
            urlInvalid
              ? "m-0! text-xs text-destructive"
              : "m-0! text-xs text-muted-foreground"
          }
        >
          {urlInvalid
            ? "Enter an https link, such as a Zoom, Google Meet or Teams meeting."
            : "Zoom, Google Meet, Teams or any https link. Only enrolled learners see it."}
        </p>
      </div>
    </div>
  );
}
