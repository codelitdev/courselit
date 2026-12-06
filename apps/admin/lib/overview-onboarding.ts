import {
  type ChecklistItemDefinition,
  type ChecklistProgress,
  checklistContextFromDraft,
  checklistItem,
  checklistOrder,
  summarizeChecklist,
  tailoredChecklistGroups,
} from "@/components/onboarding/checklist/checklist-model";

/**
 * What the Overview leads with for a new school (#1012): the first setup step
 * that isn't done, from the same checklist as the sidebar's "Onboarding n/10",
 * in the order and words the checklist page uses for this creator.
 */
export type OverviewNextStep = {
  item: ChecklistItemDefinition;
  progress: Pick<ChecklistProgress, "doneCount" | "total" | "percent">;
};

export function overviewNextStep(
  state: {
    checklistHidden: boolean;
    checklist: ReadonlyArray<{ key: ChecklistItemDefinition["key"]; done: boolean }>;
    /** The wizard draft: its answers and first offer tailor the step (#1018). */
    draft?: Record<string, unknown>;
  } | null,
): OverviewNextStep | null {
  if (!state || state.checklistHidden) return null;
  const groups = tailoredChecklistGroups(
    state.draft ? checklistContextFromDraft(state.draft) : null,
  );
  const progress = summarizeChecklist(state.checklist, checklistOrder(groups));
  if (progress.allDone || !progress.firstTodo) return null;
  return {
    item: checklistItem(progress.firstTodo, groups),
    progress: {
      doneCount: progress.doneCount,
      total: progress.total,
      percent: progress.percent,
    },
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whole days left in the CourseLit trial, counting a part day as one, so the
 * last day reads 1. Null once it has ended, or when there is no trial.
 */
export function trialDaysLeft(
  trialEndsAt: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!trialEndsAt) return null;
  const ends = Date.parse(trialEndsAt);
  if (Number.isNaN(ends)) return null;
  const left = ends - now.getTime();
  if (left <= 0) return null;
  return Math.ceil(left / DAY_MS);
}

/**
 * "12 days left in your trial" while trialing; "Last day of your trial" in its
 * final 24 hours; null when the school is not trialing or the trial ended.
 */
export function trialBadge(
  trialEndsAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const days = trialDaysLeft(trialEndsAt, now);
  if (days === null) return null;
  return days === 1 ? "Last day of your trial" : `${days} days left in your trial`;
}
