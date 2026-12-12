/** The link a team invitation's email carries; the token stays in the fragment. */
export function teamInvitationLink(
  origin: string,
  invitationId: string,
  token: string,
): string {
  const url = new URL(`/team-invitations/${encodeURIComponent(invitationId)}`, origin);
  url.hash = `token=${encodeURIComponent(token)}`;
  return url.toString();
}

/** The "Invitation ready" card's invitation, or null once that invitation is revoked (#1086). */
export function inviteAfterRevoke<T extends { invitationId: string }>(
  lastInvite: T | null,
  revokedId: string,
): T | null {
  return lastInvite?.invitationId === revokedId ? null : lastInvite;
}

export const UNUSABLE_INVITATION_MESSAGE =
  "This invitation was revoked or has expired. Ask the school owner for a new one.";

export const WRONG_ACCOUNT_INVITATION_MESSAGE =
  "This invitation was sent to a different email address. Sign out, then sign in with the email the invitation was sent to.";

/**
 * Whether the invitation page was refused because the signed-in account isn't
 * the invited one: the API answers 403 to anyone but the invitee (#1165).
 */
export function isWrongAccountInvitation(status: number): boolean {
  return status === 403;
}

/** What the invitation page says when the invitation can't be loaded. */
export function invitationLoadError(
  status: number,
  message: string | undefined,
): string {
  // A revoked, expired, accepted or mistyped link is "not found" (#1086).
  if (status === 404) return UNUSABLE_INVITATION_MESSAGE;
  if (isWrongAccountInvitation(status)) return WRONG_ACCOUNT_INVITATION_MESSAGE;
  return message || "Unable to load this invitation.";
}

/** Where the invitation page sends someone to sign in, returning to the invitation. */
export function invitationLoginPath(invitationId: string): string {
  const next = `/team-invitations/${encodeURIComponent(invitationId)}`;
  return `/login?${new URLSearchParams({ next }).toString()}`;
}

/**
 * The name the invitation page suggests. Sign-in names a new account after its
 * email's local part; that placeholder isn't offered, so the invitee types
 * the name the team will see (#1166).
 */
export function invitationNameDefault(
  name: string | null | undefined,
  email: string | null | undefined,
): string {
  const current = name?.trim() ?? "";
  const localPart = email?.split("@")[0]?.trim() ?? "";
  if (!current || current === localPart) return "";
  return current;
}

/** The name to save before accepting, or null when it is unchanged. */
export function invitationNameToSave(
  input: string,
  currentName: string | null | undefined,
): string | null {
  const name = input.trim();
  if (!name || name === (currentName?.trim() ?? "")) return null;
  return name;
}
