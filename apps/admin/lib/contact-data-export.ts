import type { ExportContactDataResult } from "@courselit/api-contract";

export type ContactDataFile = {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
};

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Asks the API for everything the school holds about one contact, as a zip.
 * Throws with a message for the contact page when the export is refused.
 */
export async function requestContactDataExport(
  schoolId: string,
  contactId: string,
): Promise<ContactDataFile> {
  const response = await fetch(
    `/api/v1/contacts/${encodeURIComponent(contactId)}/data-export`,
    {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "x-school-id": schoolId, "content-type": "application/json" },
      body: JSON.stringify({ format: "zip" }),
    },
  );
  if (response.status === 403) {
    throw new Error("You don't have permission to export this contact's data.");
  }
  if (!response.ok) throw new Error("Unable to export this contact's data. Try again.");
  const result = (await response.json()) as ExportContactDataResult;
  if (!result.contentBase64)
    throw new Error("Unable to export this contact's data. Try again.");
  return {
    fileName: result.fileName,
    contentType: result.contentType,
    bytes: base64ToBytes(result.contentBase64),
  };
}

/** Hands the file to the browser as a download. */
export function saveContactDataFile(file: ContactDataFile): void {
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
