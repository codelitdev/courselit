/**
 * Starter copy and save status for the email a learner gets when a dripped
 * section unlocks. Sections belong to courses and downloads, so the copy
 * doesn't name the product type (#1179).
 */
export const DEFAULT_UNLOCK_SUBJECT = "A new section is open";

export const DEFAULT_UNLOCK_BODY = `# ${DEFAULT_UNLOCK_SUBJECT}\n\nThe next part is now available. Sign in to pick up where you left off.`;

/**
 * The subject the editor opens with: the saved one, or the starter subject
 * for an email that was never saved.
 */
export function initialUnlockSubject(saved: {
  subject: string;
  updatedAt: string | null;
}): string {
  return saved.updatedAt === null && !saved.subject.trim()
    ? DEFAULT_UNLOCK_SUBJECT
    : saved.subject;
}

export type UnlockEmailStatus = "saving" | "saved" | "unsaved" | null;

/**
 * What the header says about saving. An email that was never saved and
 * isn't edited yet says nothing: it has no unsaved changes.
 */
export function unlockEmailStatus(state: {
  saving: boolean;
  saved: boolean;
  edited: boolean;
}): UnlockEmailStatus {
  if (state.saving) return "saving";
  if (state.edited) return "unsaved";
  return state.saved ? "saved" : null;
}
