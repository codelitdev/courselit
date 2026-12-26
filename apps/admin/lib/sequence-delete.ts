import { countNoun } from "./count-noun";

/** What deleting a sequence stops, for its confirmation. */
export function sequenceDeleteDescription(sequence: {
  status: string;
  entrantsCount?: number;
}): string {
  const count = sequence.entrantsCount ?? 0;
  const contacts = `${count} ${countNoun(count, "contact")} ${count === 1 ? "is" : "are"} in it now`;
  const effect =
    sequence.status === "active"
      ? `This sequence is active, and ${contacts}. No more of its emails will be sent.`
      : count > 0
        ? `This sequence isn't active, and ${contacts}.`
        : "";
  return [
    effect,
    "This will permanently delete the sequence and its emails. This action cannot be undone.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Deletes a sequence after its confirmation. An active one is paused first,
 * because it can't be deleted while it sends. A failed pause isn't reported
 * on its own: a sequence that is still active then refuses to be deleted.
 */
export async function deleteSequence(
  request: (method: "POST" | "DELETE", path: string) => Promise<Response>,
  sequenceId: string,
  status: string,
): Promise<{ response: Response; paused: boolean }> {
  const path = encodeURIComponent(sequenceId);
  const paused = status === "active" && (await request("POST", `${path}/pause`)).ok;
  return { response: await request("DELETE", path), paused };
}

export function sequenceDeleteErrorMessage(reason: string): string {
  return reason === "sequence_active"
    ? "This sequence is still active. Pause it, then delete it."
    : reason;
}
