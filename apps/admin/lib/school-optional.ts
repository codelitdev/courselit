const SCHOOL_OPTIONAL_PREFIXES = [
  "/schools",
  "/onboarding/setup",
  "/invitations/accept",
  "/team-invitations",
];

/**
 * Whether an admin page opens for someone who has no school yet. Their own
 * account does; its billing page belongs to a school.
 */
export function isSchoolOptional(pathname: string): boolean {
  return (
    /^\/account\/?$/.test(pathname) ||
    SCHOOL_OPTIONAL_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}
