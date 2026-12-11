/**
 * The community welcome flow: the owner's welcome message, shown once in the
 * app and emailed on joining, and the getting-started checklist new members
 * see on Home. Kept free of zod so client components can import it.
 */

/** The longest welcome message an owner can write, in characters. */
export const COMMUNITY_WELCOME_MESSAGE_MAX = 5_000;

/** The getting-started checklist's steps, in the order members see them. */
export const COMMUNITY_ONBOARDING_STEPS = [
  "completeProfile",
  "introduceYourself",
  "firstComment",
] as const;

export type CommunityOnboardingStep = (typeof COMMUNITY_ONBOARDING_STEPS)[number];

/**
 * The welcome message as paragraphs: blank lines separate them. Single line
 * breaks inside a paragraph are kept.
 */
export function communityWelcomeParagraphs(message: string): string[] {
  return message
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

/**
 * Whether a member's profile counts as filled in for the checklist: a photo
 * and a bio, which are what other members see first.
 */
export function communityProfileComplete(profile: {
  hasAvatar: boolean;
  bio: string;
}): boolean {
  return profile.hasAvatar && profile.bio.trim().length > 0;
}
