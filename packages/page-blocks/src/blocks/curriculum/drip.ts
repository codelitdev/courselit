import type { CourseLitProductPreview } from "../shared/types";

/** When a dripped section opens, as the sales page says it. */
export type SectionDripNotice =
  | { kind: "days"; days: number }
  | { kind: "date"; date: Date };

const DAY_SECONDS = 24 * 60 * 60;

type DripProduct = Pick<CourseLitProductPreview, "enrolled" | "sections" | "lessons">;

/**
 * The unlock notice for each dripped section of a course's curriculum.
 *
 * Visitors see the schedule: a relative drip counts from the previous
 * relative drip (as the API unlocks it), so its notice is the running total
 * of days after enrolling; an exact-date drip names its date until it has
 * passed. An enrolled learner sees their own date instead, while every
 * lesson in the section is still waiting.
 */
export function sectionDripNotices(
  product: DripProduct,
  now: Date,
): Map<string, SectionDripNotice> {
  const notices = new Map<string, SectionDripNotice>();
  if (product.enrolled) {
    for (const section of product.sections) {
      const lessons = product.lessons.filter((lesson) => lesson.sectionId === section.id);
      const unlocks = lessons.map((lesson) =>
        lesson.availableAt ? new Date(lesson.availableAt) : null,
      );
      if (
        unlocks.length === 0 ||
        unlocks.some((date) => !date || Number.isNaN(date.getTime()) || date <= now)
      ) {
        continue;
      }
      const earliest = Math.min(...unlocks.map((date) => date!.getTime()));
      notices.set(section.id, { kind: "date", date: new Date(earliest) });
    }
    return notices;
  }

  let relativeSeconds = 0;
  for (const section of product.sections) {
    if (!section.dripEnabled) continue;
    if (section.dripType === "exact-date") {
      const date = section.dripAt ? new Date(section.dripAt) : null;
      if (date && !Number.isNaN(date.getTime()) && date > now) {
        notices.set(section.id, { kind: "date", date });
      }
      continue;
    }
    if (section.dripType === "relative-date") {
      relativeSeconds += Math.max(0, section.dripDelaySeconds ?? 0);
      const days = Math.ceil(relativeSeconds / DAY_SECONDS);
      if (days > 0) notices.set(section.id, { kind: "days", days });
    }
  }
  return notices;
}
