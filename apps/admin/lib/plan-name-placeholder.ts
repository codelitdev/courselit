/** What a payment plan is for: a product of a kind, or a community. */
export type PlanResourceKind = "course" | "download" | "community";

/**
 * The example in the plan-name field, matched to what the plan sells: a
 * download isn't "course access" and a community isn't a course.
 */
export function planNamePlaceholder(kind: PlanResourceKind | null | undefined): string {
  switch (kind) {
    case "download":
      return "e.g. Full download";
    case "community":
      return "e.g. Monthly membership";
    case "course":
      return "e.g. Full course access";
    default:
      return "e.g. Standard";
  }
}
