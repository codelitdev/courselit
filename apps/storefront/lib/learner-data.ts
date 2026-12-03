/** A repeated deletion request reaches the school again only after a week. */
export const DELETION_REMINDER_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** Hands a file to the browser as a download. */
export function saveFile(file: {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
}): void {
  const url = URL.createObjectURL(
    new Blob([file.bytes as BlobPart], { type: file.contentType }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Whether asking again would remind the school, a week after the last request. */
export function canRemindAboutDeletion(
  deletionRequestedAt: string | null,
  now: Date = new Date(),
): boolean {
  if (!deletionRequestedAt) return true;
  const at = new Date(deletionRequestedAt).getTime();
  if (Number.isNaN(at)) return true;
  return now.getTime() - at >= DELETION_REMINDER_AFTER_MS;
}

export function formatRequestDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(
    new Date(value),
  );
}
