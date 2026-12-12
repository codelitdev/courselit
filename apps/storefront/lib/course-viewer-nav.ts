import { courseViewerPath } from "@/components/layout/course-viewer-shell";
import {
  type CourseViewerEntryPoint,
  courseViewerExitHref,
  courseViewerHref,
} from "@/components/layout/course-viewer-sidebar";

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
