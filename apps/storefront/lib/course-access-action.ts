/**
 * What the course overview offers a learner who has no access yet: the
 * product's plans, a free enrollment, or nothing. Nothing while the product is
 * still loading or failed to load, so the placeholder never shows a live
 * Enroll button for a product the page doesn't know yet (an email's
 * "Download now" link is opened by learners who already have access).
 */
export type CourseAccessAction = "none" | "plans" | "enroll";

export function courseAccessAction(
  product: {
    kind: "course" | "download";
    enrolled: boolean;
    plans?: readonly unknown[];
  } | null,
  previewToken: string | null,
): CourseAccessAction {
  if (previewToken || !product || product.enrolled) return "none";
  if ((product.plans ?? []).length > 0) return "plans";
  return product.kind === "download" ? "none" : "enroll";
}
