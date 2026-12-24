/**
 * Whether a failed request was refused because the school is read-only: it
 * takes no new members, purchases or sign-ups until its owner brings it back.
 */
export async function refusedAsReadOnly(response: Response): Promise<boolean> {
  const body = (await response.json().catch(() => null)) as {
    details?: { reason?: unknown };
  } | null;
  return body?.details?.reason === "school_read_only";
}
