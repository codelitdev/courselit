import type { PublicProductDetail } from "@/lib/courselit-public";

/**
 * The browser tab title of the course viewer: the lesson and course
 * ("Posture check · Desk Yoga Reset"), or the course alone. The school's name
 * is added by the layout's title template. Null when the course isn't public,
 * so the page keeps the school's default title.
 */
export function courseViewerTitle(
  product: Pick<PublicProductDetail, "title" | "lessons"> | null,
  lessonId?: string,
): string | null {
  const courseTitle = product?.title?.trim();
  if (!courseTitle) return null;
  const lessonTitle = lessonId
    ? product?.lessons?.find((lesson) => lesson.id === lessonId)?.title?.trim()
    : undefined;
  return lessonTitle ? `${lessonTitle} · ${courseTitle}` : courseTitle;
}
