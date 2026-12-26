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
