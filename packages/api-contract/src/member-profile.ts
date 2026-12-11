// Limits and checks for learner and community member profiles. Kept in their
// own module so client components can import them without the whole contract.

/** The most links a learner's profile holds. */
export const PROFILE_LINKS_MAX = 5;
/** The most profile fields a community defines. */
export const COMMUNITY_PROFILE_FIELDS_MAX = 10;
/** The most options a single-select profile field offers. */
export const COMMUNITY_PROFILE_FIELD_OPTIONS_MAX = 20;
export const PROFILE_HEADLINE_MAX = 120;
export const PROFILE_LOCATION_MAX = 120;
export const COMMUNITY_PROFILE_FIELD_VALUE_MAX = 200;

/** Whether a profile link is an absolute http(s) URL. */
export function isProfileLinkUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.host);
  } catch {
    return false;
  }
}
