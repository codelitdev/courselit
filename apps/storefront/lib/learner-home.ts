/**
 * What the learner home (`/dashboard`) shows. Like main's "My content", the
 * community feed is home only for learners who can open a community space;
 * everyone else (a course-only learner, or a school with no community) gets
 * their products. Course discussions stay in the sidebar either way.
 */
export function learnerHomeView(
  spaces: ReadonlyArray<{ productId?: string | null }>,
): "feed" | "products" {
  return spaces.some((space) => !space.productId) ? "feed" : "products";
}
