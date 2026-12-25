import type { CommunityProfileField, ProfileLink } from "@courselit/api-contract";
import { isProfileLinkUrl, PROFILE_LINKS_MAX } from "@courselit/api-contract/member-profile";

/** A profile link as the learner types it, before it is checked. */
export type ProfileLinkDraft = { label: string; url: string };

export type ProfileLinkProblem = "labelRequired" | "urlRequired" | "urlInvalid";

/**
 * The links to save from the rows the learner filled in: blank rows are
 * dropped, and each row that can't be saved gets the reason why (by row).
 */
export function validateProfileLinks(drafts: readonly ProfileLinkDraft[]): {
  links: ProfileLink[];
  problems: Array<ProfileLinkProblem | null>;
  valid: boolean;
} {
  const links: ProfileLink[] = [];
  const problems = drafts.map((draft): ProfileLinkProblem | null => {
    const label = draft.label.trim();
    const url = draft.url.trim();
    if (!label && !url) return null;
    if (!label) return "labelRequired";
    if (!url) return "urlRequired";
    if (!isProfileLinkUrl(url)) return "urlInvalid";
    links.push({ label, url });
    return null;
  });
  const valid =
    problems.every((problem) => problem === null) && links.length <= PROFILE_LINKS_MAX;
  return { links, problems, valid };
}

/** Whether two saved link lists are the same, in the same order. */
export function sameProfileLinks(
  a: readonly ProfileLink[],
  b: readonly ProfileLink[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (link, index) => link.label === b[index]?.label && link.url === b[index]?.url,
    )
  );
}

/**
 * The `customFields` body for saving community profile answers. It replaces
 * every answer, so it holds one entry per field with a usable answer: text
 * trimmed, and a choice only when it is still one of the field's options.
 */
export function communityFieldAnswersBody(
  fields: readonly CommunityProfileField[],
  answers: Readonly<Record<string, string>>,
): Record<string, string> {
  const body: Record<string, string> = {};
  for (const field of fields) {
    const value = (answers[field.id] ?? "").trim();
    if (!value) continue;
    if (field.type === "select" && !field.options.includes(value)) continue;
    body[field.id] = value;
  }
  return body;
}

/** Whether two sets of answers differ, ignoring blank answers. */
export function communityFieldAnswersChanged(
  fields: readonly CommunityProfileField[],
  saved: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): boolean {
  const a = communityFieldAnswersBody(fields, saved);
  const b = communityFieldAnswersBody(fields, current);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].some((key) => a[key] !== b[key]);
}

export type DirectoryFilters = {
  search?: string;
  spaceId?: string;
  planId?: string;
  cursor?: string | null;
  limit?: number;
};

/** The API path that lists a page of a community's member directory. */
export function communityDirectoryPath(
  communityId: string,
  filters: DirectoryFilters = {},
): string {
  const params = new URLSearchParams();
  const search = filters.search?.trim();
  if (search) params.set("search", search);
  if (filters.spaceId) params.set("spaceId", filters.spaceId);
  if (filters.planId) params.set("planId", filters.planId);
  if (filters.cursor) params.set("cursor", filters.cursor);
  if (filters.limit) params.set("limit", String(filters.limit));
  const query = params.toString();
  return `/api/v1/learner/communities/${encodeURIComponent(communityId)}/members${
    query ? `?${query}` : ""
  }`;
}

/** The API path of one member's profile. */
export function communityMemberPath(communityId: string, memberId: string): string {
  return `/api/v1/learner/communities/${encodeURIComponent(
    communityId,
  )}/members/${encodeURIComponent(memberId)}`;
}

/** The API path of the signed-in learner's own community profile. */
export function learnerCommunityProfilePath(communityId: string): string {
  return `/api/v1/learner/communities/${encodeURIComponent(communityId)}/profile`;
}

/** The dashboard page of a member's profile. */
export function memberProfileHref(memberId: string): string {
  return `/dashboard/members/${encodeURIComponent(memberId)}`;
}

/** The dashboard page of a post, or null when it is not in a space. */
export function memberPostHref(post: {
  id: string;
  spaceId: string | null;
}): string | null {
  if (!post.spaceId) return null;
  return `/dashboard/s/${encodeURIComponent(post.spaceId)}/${encodeURIComponent(post.id)}`;
}

export type DirectoryUnavailable = "off" | "forbidden" | "error";

/**
 * Why the directory (or a profile in it) could not be shown, from a failed
 * request: 404 means the directory is off, the member isn't in it or the
 * viewer isn't a member; 403 that the viewer may not use it.
 */
export function directoryUnavailableReason(error: unknown): DirectoryUnavailable {
  const status =
    error && typeof error === "object" && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  if (status === 404) return "off";
  if (status === 403) return "forbidden";
  return "error";
}

export type MemberBadge = "owner" | "moderator" | "team";

/** The badges shown next to a member: their community role, and team. */
export function memberBadges(member: {
  role: "member" | "moderator" | "owner";
  team: boolean;
}): MemberBadge[] {
  const badges: MemberBadge[] = [];
  if (member.role !== "member") badges.push(member.role);
  if (member.team) badges.push("team");
  return badges;
}

/** Up to two initials for an avatar without a photo. */
export function memberInitials(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.slice(0, 1))
    .join("");
  return (initials || "?").toUpperCase();
}
