/** Readable text for a failed /v1/spaces request. */
export function spaceErrorMessage(
  body: { message?: string; details?: { reason?: string } } | null | undefined,
): string {
  if (body?.details?.reason === "space_name_taken") {
    return "A space with this name already exists. Pick another name.";
  }
  return body?.message || "The request could not be completed.";
}
