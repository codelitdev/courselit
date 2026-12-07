"use client";

import { ArrowRight, Clock } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/codelit/button";
import { overviewNextStep, trialBadge } from "@/lib/overview-onboarding";
import { BILLING_PAGE_HREF } from "@/lib/plan-picker";
import { useChecklistAction } from "./use-checklist-action";
import { useOnboarding } from "./use-onboarding";

/** "N days left in your trial", linking to Billing and plan. Owner only. */
export function OverviewTrialBadge() {
  const { isOwner, state } = useOnboarding();
  const text = isOwner ? trialBadge(state?.billing.trialEndsAt) : null;
  if (!text) return null;
  return (
    <Link
      href={BILLING_PAGE_HREF}
      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--primary-soft)] px-3 text-sm font-medium text-primary hover:underline"
    >
      <Clock aria-hidden className="size-4" />
      {text}
    </Link>
  );
}

/**
 * The first setup step that isn't done, so a new school's Overview leads with
 * what to do next (#1012). Reads the onboarding state the sidebar already
 * loaded; gone once the checklist is complete or hidden.
 */
export function OverviewNextStepCard() {
  const { isOwner, state } = useOnboarding();
  const { go, busy } = useChecklistAction("/");
  const next = isOwner ? overviewNextStep(state) : null;
  if (!next) return null;
  const { item, progress } = next;
  return (
    <Card className="flex flex-row flex-wrap items-center gap-4 p-5">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Next step
        </p>
        <h2 className="text-base font-semibold">{item.title}</h2>
        <p className="text-sm text-muted-foreground">{item.why}</p>
        <div className="flex items-center gap-3 pt-2">
          <div
            className="h-1.5 w-40 max-w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Setup progress"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.doneCount}
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <Link href="/onboarding" className="text-xs text-muted-foreground hover:underline">
            {progress.doneCount} of {progress.total} setup steps done
          </Link>
        </div>
      </div>
      <Button disabled={busy === item.key} onClick={() => void go(item.key)}>
        {item.cta}
        <ArrowRight aria-hidden className="size-4" />
      </Button>
    </Card>
  );
}
