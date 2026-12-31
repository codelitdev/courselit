/** What to show when the API refuses a private file for a public place. */
export const PRIVATE_IMAGE_MESSAGE =
  "This image is private, so visitors couldn't see it for long. Choose a public image, or upload this one again here.";

/** The message for that refusal, or null for any other. */
export function privateImageErrorMessage(reason: unknown): string | null {
  return reason === "private_media_not_allowed" ? PRIVATE_IMAGE_MESSAGE : null;
}
