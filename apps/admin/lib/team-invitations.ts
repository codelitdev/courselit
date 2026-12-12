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

/** What the invitation page says when the invitation can't be loaded. */
export function invitationLoadError(
  status: number,
  message: string | undefined,
): string {
  // A revoked, expired, accepted or mistyped link is "not found" (#1086).
  if (status === 404) return UNUSABLE_INVITATION_MESSAGE;
  return message || "Unable to load this invitation.";
}
