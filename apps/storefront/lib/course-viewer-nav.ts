import { courseViewerPath } from "@/components/layout/course-viewer-shell";
import {
  type CourseViewerEntryPoint,
  courseViewerExitHref,
  courseViewerHref,
} from "@/components/layout/course-viewer-sidebar";

/**
 * Where a course's first page sends a learner: the first lesson they can open,
 * else the first locked one (its page says when it opens), else nowhere. It
 * used to link to itself when the course had no lesson to open (#1353).
 */
export function overviewLesson<T extends { id: string }>(
  lessons: readonly T[],
  canOpen: (lesson: T) => boolean,
): { lesson: T; open: boolean } | null {
  const open = lessons.find(canOpen);
  if (open) return { lesson: open, open: true };
  return lessons[0] ? { lesson: lessons[0], open: false } : null;
}

/**
 * Where a lesson's forward button goes: the next lesson, or, on the last
 * lesson ("Finish"), out of the course to where the learner came from, like
 * Exit and like main. It used to open the course's first page, which shows
 * the first lesson again, so on a one-lesson course it did nothing (#1097).
 */
export function lessonForwardHref(input: {
  productSlug: string;
  productId: string;
  nextLessonId: string | null;
  previewToken: string | null;
  entryPoint: CourseViewerEntryPoint;
}): string {
  if (!input.nextLessonId)
    return courseViewerExitHref(input.productSlug, input.entryPoint);
  return courseViewerHref(
    courseViewerPath(input.productSlug, input.productId, input.nextLessonId),
    input.previewToken,
    input.entryPoint,
  );
}
