import { hasSchoolPermission, type SchoolWithPermissions } from "./school-permissions";

/**
 * What the Overview shows in place of its numbers. Everyone lands on this page,
 * including teammates whose role doesn't include analytics (#1290).
 */
export type OverviewState = "no_access" | "ready" | "failed" | "loading";

export function canSeeOverview(school: SchoolWithPermissions | null | undefined): boolean {
  return hasSchoolPermission(school, "analytics:read");
}

export function overviewState(input: {
  school: SchoolWithPermissions | null | undefined;
  loaded: boolean;
  failed: boolean;
}): OverviewState {
  if (!canSeeOverview(input.school)) return "no_access";
  if (input.failed) return "failed";
  return input.loaded ? "ready" : "loading";
}
