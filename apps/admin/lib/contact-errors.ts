const REASONS: Record<string, string> = {
  contact_is_team_member:
    "This contact is on your team. Only someone who can manage that team member can do this.",
  cannot_deactivate_school_owner:
    "The school owner can't be deactivated. Transfer the ownership first.",
  cannot_delete_school_owner:
    "The school owner can't be removed. Transfer the ownership first.",
  cannot_deactivate_own_account: "You can't deactivate your own account.",
  segment_name_taken:
    "You already have a segment with this name. Choose another name.",
};

/** What to show when saving or removing a contact or a segment was refused. */
export function contactErrorMessage(body: unknown, fallback: string): string {
  const { message, details } = (body ?? {}) as {
    message?: string;
    details?: { reason?: string } | null;
  };
  return REASONS[details?.reason ?? ""] ?? message ?? fallback;
}
