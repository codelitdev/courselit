import { describe, expect, it } from "bun:test";
import {
  communityWelcomeView,
  type LearnerCommunityWelcome,
} from "./community-welcome";

const base: LearnerCommunityWelcome = {
  communityId: "com_1",
  communityName: "Pixel Club",
  message: "Hi!\n\nStart in General.",
  messageSeen: false,
  checklistEnabled: true,
  checklistDismissed: false,
  steps: {
    completeProfile: false,
    introduceYourself: true,
    firstComment: false,
  },
};

describe("communityWelcomeView", () => {
  it("shows nothing before the welcome state loads", () => {
    expect(communityWelcomeView(null)).toEqual({
      message: null,
      checklist: null,
      profileNudge: false,
    });
  });

  it("shows the message until the member closes it", () => {
    expect(communityWelcomeView(base).message).toEqual(["Hi!", "Start in General."]);
    expect(communityWelcomeView({ ...base, messageSeen: true }).message).toBeNull();
    expect(communityWelcomeView({ ...base, message: "  " }).message).toBeNull();
  });

  it("lists the checklist's steps in order with progress", () => {
    expect(communityWelcomeView(base).checklist).toEqual({
      steps: [
        { step: "completeProfile", done: false },
        { step: "introduceYourself", done: true },
        { step: "firstComment", done: false },
      ],
      done: 1,
      total: 3,
    });
    expect(communityWelcomeView(base).profileNudge).toBe(false);
  });

  it("hides the checklist once dismissed, finished or turned off", () => {
    expect(
      communityWelcomeView({ ...base, checklistDismissed: true }).checklist,
    ).toBeNull();
    expect(
      communityWelcomeView({
        ...base,
        steps: {
          completeProfile: true,
          introduceYourself: true,
          firstComment: true,
        },
      }).checklist,
    ).toBeNull();
    expect(
      communityWelcomeView({ ...base, checklistEnabled: false }).checklist,
    ).toBeNull();
  });

  it("nudges for the profile when the checklist is off, until done or dismissed", () => {
    const off = { ...base, checklistEnabled: false };
    expect(communityWelcomeView(off).profileNudge).toBe(true);
    expect(
      communityWelcomeView({
        ...off,
        steps: { ...off.steps, completeProfile: true },
      }).profileNudge,
    ).toBe(false);
    expect(
      communityWelcomeView({ ...off, checklistDismissed: true }).profileNudge,
    ).toBe(false);
  });
});
