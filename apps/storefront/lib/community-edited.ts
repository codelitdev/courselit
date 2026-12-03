/** The words of the "Edited" note, in one language. */
export type EditedNoteText = {
  label: string;
  /** The tooltip, with when the content was last edited. */
  title: (editedAt: Date) => string;
};

/**
 * English, for callers not yet translated. Translated callers pass text built
 * from the `community.editedNote` messages and `useFormatter()`.
 */
const ENGLISH_EDITED_NOTE_TEXT: EditedNoteText = {
  label: "Edited",
  title: (editedAt) =>
    `Edited ${new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(editedAt)}`,
};

/**
 * The "Edited" note shown next to a community post's or comment's date.
 * Null when it was never edited or the date can't be read.
 */
export function editedNote(
  editedAt: string | null | undefined,
  text: EditedNoteText = ENGLISH_EDITED_NOTE_TEXT,
): { label: string; title: string } | null {
  if (!editedAt) return null;
  const date = new Date(editedAt);
  if (Number.isNaN(date.getTime())) return null;
  return { label: text.label, title: text.title(date) };
}
