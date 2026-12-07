/**
 * The optional "about you" answers a new creator gives in the setup wizard
 * (#1018): what they teach, what they plan to sell and how big their audience
 * is. Stored in the onboarding draft (`draft.profile`) and read back to
 * suggest the first offer and to order and word the setup checklist.
 */

export type SellKind = "course" | "community" | "download" | "coaching";
export type AudienceSize = "none" | "small" | "large";

export type CreatorProfile = {
  /** What they teach, in their own words. Optional. */
  teach: string;
  /** What they plan to sell; empty when skipped. */
  sell: SellKind[];
  audience: AudienceSize | null;
};

export const TEACH_MAX = 80;

export const SELL_OPTIONS: ReadonlyArray<{ value: SellKind; label: string }> = [
  { value: "course", label: "Courses" },
  { value: "community", label: "A community" },
  { value: "download", label: "Downloads" },
  { value: "coaching", label: "Coaching or 1:1 sessions" },
];

export const AUDIENCE_OPTIONS: ReadonlyArray<{ value: AudienceSize; label: string }> = [
  { value: "none", label: "Just starting" },
  { value: "small", label: "Under 1,000 people" },
  { value: "large", label: "1,000 or more" },
];

const SELL_KINDS = SELL_OPTIONS.map((option) => option.value);
const AUDIENCE_SIZES = AUDIENCE_OPTIONS.map((option) => option.value);

export function emptyCreatorProfile(): CreatorProfile {
  return { teach: "", sell: [], audience: null };
}

/** Reads a stored profile, dropping anything unknown or malformed. */
export function parseCreatorProfile(value: unknown): CreatorProfile {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const sell = Array.isArray(raw.sell)
    ? SELL_KINDS.filter((kind) => (raw.sell as unknown[]).includes(kind))
    : [];
  return {
    teach: typeof raw.teach === "string" ? raw.teach.slice(0, TEACH_MAX) : "",
    sell,
    audience: AUDIENCE_SIZES.includes(raw.audience as AudienceSize)
      ? (raw.audience as AudienceSize)
      : null,
  };
}

/** Adds or removes one thing they sell, keeping the options' order. */
export function toggleSell(profile: CreatorProfile, kind: SellKind): CreatorProfile {
  const has = profile.sell.includes(kind);
  return {
    ...profile,
    sell: SELL_KINDS.filter((item) => (item === kind ? !has : profile.sell.includes(item))),
  };
}

export function hasProfileAnswers(profile: CreatorProfile): boolean {
  return Boolean(profile.teach.trim()) || profile.sell.length > 0 || profile.audience !== null;
}
