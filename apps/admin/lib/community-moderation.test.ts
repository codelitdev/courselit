import { describe, expect, it } from "bun:test";
import {
  billingContinuesWarning,
  commentsLockAction,
  type ModerationEvent,
  moderationActionsFor,
  moderationDialogCopy,
  moderationEventText,
  moderationRequest,
  mutedLabel,
  parseModerationDays,
  restrictionLabel,
} from "./community-moderation";

const date = (iso: string) => iso.slice(0, 10);

describe("community moderation actions", () => {
  it("offers nothing on the owner", () => {
    expect(
      Object.values(moderationActionsFor({ status: "active", role: "owner" })).some(
        Boolean,
      ),
    ).toBe(false);
  });

  it("offers ban, suspend and mute to an active member, and lifting what's in force", () => {
    expect(moderationActionsFor({ status: "active", role: "member" })).toEqual({
      ban: true,
      suspend: true,
      unban: false,
      mute: true,
      unmute: false,
      removeContent: true,
    });
    expect(
      moderationActionsFor({ status: "banned", role: "member", bannedUntil: null }),
    ).toMatchObject({ ban: false, suspend: false, unban: true, mute: false });
    // A suspension can be turned into a ban.
    expect(
      moderationActionsFor({
        status: "banned",
        role: "member",
        bannedUntil: "2026-03-08T00:00:00.000Z",
      }),
    ).toMatchObject({ ban: true, unban: true });
    expect(
      moderationActionsFor({ status: "active", role: "moderator", muted: true }),
    ).toMatchObject({ mute: false, unmute: true });
  });
});

describe("community moderation requests", () => {
  it("reads whole days in range only", () => {
    expect(parseModerationDays("7")).toBe(7);
    expect(parseModerationDays(" 30 ")).toBe(30);
    for (const bad of ["", "0", "-1", "1.5", "abc", "3651"]) {
      expect(parseModerationDays(bad)).toBeNull();
    }
  });

  it("builds a ban, a suspension, a mute and a clean-up", () => {
    expect(
      moderationRequest("ban", { days: "", reason: " Spam ", removeContent: true }),
    ).toEqual({ ok: true, verb: "ban", body: { reason: "Spam", removeContent: true } });
    expect(
      moderationRequest("suspend", { days: "3", reason: "", removeContent: false }),
    ).toEqual({ ok: true, verb: "ban", body: { reason: undefined, days: 3 } });
    expect(
      moderationRequest("suspend", { days: "", reason: "", removeContent: false }).ok,
    ).toBe(false);
    expect(
      moderationRequest("mute", { days: "", reason: "", removeContent: false }),
    ).toEqual({
      ok: true,
      verb: "mute",
      body: { reason: undefined },
    });
    expect(
      moderationRequest("mute", { days: "2", reason: "", removeContent: false }),
    ).toEqual({
      ok: true,
      verb: "mute",
      body: { reason: undefined, days: 2 },
    });
    expect(
      moderationRequest("mute", { days: "x", reason: "", removeContent: false }).ok,
    ).toBe(false);
    expect(
      moderationRequest("remove_content", {
        days: "",
        reason: "Spam",
        removeContent: false,
      }),
    ).toEqual({ ok: true, verb: "remove-content", body: { reason: "Spam" } });
  });

  it("says what each action does", () => {
    expect(moderationDialogCopy("ban", "Sam").title).toBe("Ban Sam?");
    expect(moderationDialogCopy("suspend", "Sam").description).toContain("ends");
    expect(moderationDialogCopy("mute", "Sam").description).toContain("still read");
    expect(moderationDialogCopy("remove_content", "Sam").description).toContain(
      "stay a member",
    );
  });

  it("warns that billing continues for a member with a subscription", () => {
    expect(billingContinuesWarning({ subscriptionId: "sub_1" }, "ban")).toContain(
      "keeps renewing",
    );
    expect(
      billingContinuesWarning({ subscriptionId: "sub_1" }, "remove_content"),
    ).toBeNull();
    expect(billingContinuesWarning({ subscriptionId: null }, "suspend")).toBeNull();
  });
});

describe("community moderation history and labels", () => {
  const event = (overrides: Partial<ModerationEvent>): ModerationEvent => ({
    id: "cma_1",
    action: "banned",
    reason: null,
    expiresAt: null,
    removedPosts: 0,
    removedComments: 0,
    actor: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    ...overrides,
  });

  it("describes each entry", () => {
    expect(moderationEventText(event({}), date)).toBe("Banned");
    expect(
      moderationEventText(
        event({
          action: "suspended",
          expiresAt: "2026-03-08T00:00:00.000Z",
          removedPosts: 2,
          removedComments: 1,
        }),
        date,
      ),
    ).toBe("Suspended until 2026-03-08 and removed 2 posts and 1 comment");
    expect(moderationEventText(event({ action: "unbanned" }), date)).toBe("Ban lifted");
    expect(moderationEventText(event({ action: "muted" }), date)).toBe("Muted");
    expect(
      moderationEventText(
        event({ action: "muted", expiresAt: "2026-03-02T00:00:00.000Z" }),
        date,
      ),
    ).toBe("Muted until 2026-03-02");
    expect(moderationEventText(event({ action: "unmuted" }), date)).toBe("Unmuted");
    expect(
      moderationEventText(
        event({ action: "content_removed", removedPosts: 1, removedComments: 4 }),
        date,
      ),
    ).toBe("Removed 1 post and 4 comments");
  });

  it("labels banned, suspended and muted members", () => {
    expect(
      restrictionLabel({ status: "banned", role: "member", bannedUntil: null }, date),
    ).toBe("Banned");
    expect(
      restrictionLabel(
        { status: "banned", role: "member", bannedUntil: "2026-03-08T00:00:00.000Z" },
        date,
      ),
    ).toBe("Suspended until 2026-03-08");
    expect(restrictionLabel({ status: "active", role: "member" }, date)).toBeNull();
    expect(mutedLabel({ status: "active", role: "member", muted: true }, date)).toBe(
      "Muted",
    );
    expect(
      mutedLabel(
        {
          status: "active",
          role: "member",
          muted: true,
          mutedUntil: "2026-03-02T00:00:00.000Z",
        },
        date,
      ),
    ).toBe("Muted until 2026-03-02");
    expect(mutedLabel({ status: "active", role: "member" }, date)).toBeNull();
  });
});

describe("commentsLockAction", () => {
  it("offers to turn a reported post's comments off, or back on", () => {
    const post = { id: "pst_1" };
    expect(commentsLockAction({ contentType: "post", content: post })).toEqual({
      postId: "pst_1",
      lock: true,
      label: "Turn off comments",
      notice: "Comments are turned off.",
    });
    expect(
      commentsLockAction({
        contentType: "post",
        content: { ...post, commentsLocked: true },
      }),
    ).toMatchObject({ lock: false, label: "Turn on comments" });
  });

  it("offers nothing for comments, replies or removed posts", () => {
    const content = { id: "cmt_1" };
    expect(commentsLockAction({ contentType: "comment", content })).toBeNull();
    expect(commentsLockAction({ contentType: "reply", content })).toBeNull();
    expect(commentsLockAction({ contentType: "post", content: null })).toBeNull();
  });
});
