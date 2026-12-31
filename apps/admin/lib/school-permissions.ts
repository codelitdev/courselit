import type { CourseLitPermission } from "@courselit/api-contract/team-permissions";

export type SchoolWithPermissions = {
  permissions?: readonly CourseLitPermission[] | readonly string[];
};

export function hasSchoolPermission(
  school: SchoolWithPermissions | null | undefined,
  permission: CourseLitPermission,
): boolean {
  const permissions = school?.permissions;
  return Boolean(permissions?.includes(permission));
}

export function hasAnySchoolPermission(
  school: SchoolWithPermissions | null | undefined,
  permissions: readonly CourseLitPermission[],
): boolean {
  return permissions.some((permission) => hasSchoolPermission(school, permission));
}

/** The permission each section of the general settings page needs, if any. */
const SETTINGS_SECTION_PERMISSIONS: Readonly<Record<string, CourseLitPermission>> = {
  payment: "commerce:manage",
  "time-zone": "school:write",
  storage: "school:write",
  "audit-log": "school:write",
  team: "members:read",
  "login-providers": "school:read",
};

/** The permission someone lacks to open a settings section, or null if they can. */
export function missingSettingsPermission(
  section: string,
  school: SchoolWithPermissions | null,
): CourseLitPermission | null {
  const needed = SETTINGS_SECTION_PERMISSIONS[section];
  return needed && !hasSchoolPermission(school, needed) ? needed : null;
}

/** The permission someone lacks to open a section of the community, or null. */
export function missingCommunityPermission(
  section: string,
  school: SchoolWithPermissions | null,
): CourseLitPermission | null {
  if (hasSchoolPermission(school, "communities:write")) return null;
  // Everything below still loads the community first.
  const canRead = hasSchoolPermission(school, "communities:read");
  if (section === "analytics" && hasSchoolPermission(school, "analytics:read")) {
    return canRead ? null : "communities:read";
  }
  const moderated = section === "reports" || section === "posts";
  if (moderated && canRead && hasSchoolPermission(school, "communities:moderate")) {
    return null;
  }
  return "communities:write";
}
