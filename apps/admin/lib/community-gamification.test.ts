import { describe, expect, it } from "bun:test";
import {
  challengeFormToBody,
  challengeGoalSummary,
  emptyChallengeForm,
  pointsDirty,
  pointsDraft,
  pointsPayload,
} from "./community-gamification";

const settings = {
  communityId: "com_1",
  enabled: true,
  points: { post: 5, comment: 2, reactionReceived: 1, pollVote: 1, eventRsvp: 2 },
  reactionPointsDailyCap: 20,
};

describe("point values", () => {
  it("round-trips the saved values and spots changes", () => {
    const draft = pointsDraft(settings);
    expect(pointsDirty(settings, draft)).toBe(false);
    expect(pointsDirty(settings, { ...draft, post: " 5 " })).toBe(false);
    expect(pointsDirty(settings, { ...draft, post: "8" })).toBe(true);
    expect(pointsPayload({ ...draft, post: "8" })).toEqual({
      ok: true,
      body: { points: { ...settings.points, post: 8 }, reactionPointsDailyCap: 20 },
    });
  });

  it("refuses values out of range or not whole", () => {
    const draft = pointsDraft(settings);
    expect(pointsPayload({ ...draft, comment: "101" }).ok).toBe(false);
    expect(pointsPayload({ ...draft, comment: "1.5" }).ok).toBe(false);
    expect(pointsPayload({ ...draft, comment: "" }).ok).toBe(false);
    expect(pointsPayload({ ...draft, cap: "1001" }).ok).toBe(false);
    expect(pointsPayload({ ...draft, cap: "0" }).ok).toBe(true);
  });
});

describe("challenge form", () => {
  it("starts with a week-long challenge and turns into a body", () => {
    const form = emptyChallengeForm(new Date("2026-03-10T10:00:00.000Z"));
    const result = challengeFormToBody({ ...form, title: "  Share wins " });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toMatchObject({
      title: "Share wins",
      goal: "posts",
      goalCount: 3,
      spaceId: null,
      bonusPoints: 10,
    });
    expect(Date.parse(result.body.endsAt) - Date.parse(result.body.startsAt)).toBe(
      7 * 86_400_000,
    );
  });

  it("explains what is missing", () => {
    const form = emptyChallengeForm(new Date("2026-03-10T10:00:00.000Z"));
    expect(challengeFormToBody(form)).toEqual({
      ok: false,
      error: "Give the challenge a title.",
    });
    expect(challengeFormToBody({ ...form, title: "x", endsAt: form.startsAt })).toEqual(
      { ok: false, error: "It has to end after it starts." },
    );
    expect(challengeFormToBody({ ...form, title: "x", goalCount: "0" }).ok).toBe(false);
    expect(challengeFormToBody({ ...form, title: "x", bonusPoints: "" }).ok).toBe(true);
  });

  it("summarizes the goal", () => {
    expect(
      challengeGoalSummary({ goal: "posts", goalCount: 1, spaceName: "Wins" }),
    ).toBe("1 post in Wins");
    expect(
      challengeGoalSummary({ goal: "comments", goalCount: 5, spaceName: null }),
    ).toBe("5 comments in any space");
  });
});
