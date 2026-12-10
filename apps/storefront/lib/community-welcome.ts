import {
  COMMUNITY_ONBOARDING_STEPS,
  type CommunityOnboardingStep,
  communityWelcomeParagraphs,
} from "@courselit/api-contract/community-welcome";

/** The member's welcome state, as `GET /learner/communities/:id/welcome` returns it. */
export type LearnerCommunityWelcome = {
  communityId: string;
  communityName: string;
  message: string;
  messageSeen: boolean;
  checklistEnabled: boolean;
  checklistDismissed: boolean;
  steps: Record<CommunityOnboardingStep, boolean>;
};

export type CommunityWelcomeView = {
  /** The welcome message's paragraphs, while the member hasn't closed it. */
  message: string[] | null;
  /** The getting-started checklist, while it is on, open and unfinished. */
  checklist: {
    steps: Array<{ step: CommunityOnboardingStep; done: boolean }>;
    done: number;
    total: number;
  } | null;
  /**
   * The reminder to fill in the profile, when the owner turned the checklist
   * off (the checklist carries it otherwise) and the profile isn't complete.
   */
  profileNudge: boolean;
};

/** What Home shows a member to welcome them, from their welcome state. */
export function communityWelcomeView(
  welcome: LearnerCommunityWelcome | null,
): CommunityWelcomeView {
  if (!welcome) return { message: null, checklist: null, profileNudge: false };
  const paragraphs = welcome.messageSeen
    ? []
    : communityWelcomeParagraphs(welcome.message);
  const steps = COMMUNITY_ONBOARDING_STEPS.map((step) => ({
    step,
    done: welcome.steps[step],
  }));
  const done = steps.filter((item) => item.done).length;
  const open = !welcome.checklistDismissed;
  return {
    message: paragraphs.length > 0 ? paragraphs : null,
    checklist:
      open && welcome.checklistEnabled && done < steps.length
        ? { steps, done, total: steps.length }
        : null,
    profileNudge: open && !welcome.checklistEnabled && !welcome.steps.completeProfile,
  };
}
