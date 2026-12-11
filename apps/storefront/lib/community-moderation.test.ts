import { describe, expect, test } from "bun:test";
import {
  commentComposerState,
  communityRestriction,
  composerAcceptsComments,
  learnerModerationBody,
  moderationDaysField,
  parseModerationDays,
} from "./community-moderation";

const now = new Date("2026-03-01T00:00:00.000Z");

describe("parseModerationDays", () => {
  test("takes whole days within the limit and treats an empty box as none", () => {
    expect(parseModerationDays("")).toBeNull();
    expect(parseModerationDays("  ")).toBeNull();
    expect(parseModerationDays("7")).toBe(7);
    expect(parseModerationDays(" 3650 ")).toBe(3650);
    expect(parseModerationDays("0")).toBe("invalid");
    expect(parseModerationDays("3651")).toBe("invalid");
    expect(parseModerationDays("1.5")).toBe("invalid");
    expect(parseModerationDays("-2")).toBe("invalid");
    expect(parseModerationDays("abc")).toBe("invalid");
  });

  test("suspending needs days, muting may have them, the rest don't take any", () => {
    expect(moderationDaysField("suspend")).toBe("required");
    expect(moderationDaysField("mute")).toBe("optional");
    expect(moderationDaysField("ban")).toBeNull();
    expect(moderationDaysField("removeContent")).toBeNull();
  });
});

describe("learnerModerationBody", () => {
  const base = { days: "", reason: "", removeContent: false };

  test("a ban has no days; a suspension is a ban with days", () => {
    expect(learnerModerationBody({ ...base, choice: "ban", days: "5" })).toEqual({
      ok: true,
      body: { action: "ban", reason: null },
    });
    expect(
      learnerModerationBody({
        ...base,
        choice: "suspend",
        days: "5",
        reason: " Spam ",
        removeContent: true,
      }),
    ).toEqual({
      ok: true,
      body: { action: "ban", days: 5, reason: "Spam", removeContent: true },
    });
  });

  test("a suspension without valid days isn't sent", () => {
    expect(learnerModerationBody({ ...base, choice: "suspend" })).toEqual({
      ok: false,
      error: "daysInvalid",
    });
    expect(learnerModerationBody({ ...base, choice: "suspend", days: "0" })).toEqual({
      ok: false,
      error: "daysInvalid",
    });
  });

  test("a mute lasts until lifted unless days are given", () => {
    expect(learnerModerationBody({ ...base, choice: "mute" })).toEqual({
      ok: true,
      body: { action: "mute", reason: null },
    });
    expect(learnerModerationBody({ ...base, choice: "mute", days: "2" })).toEqual({
      ok: true,
      body: { action: "mute", days: 2, reason: null },
    });
    expect(learnerModerationBody({ ...base, choice: "mute", days: "x" }).ok).toBe(false);
  });

  test("removing content and lifting restrictions map to their actions", () => {
    expect(learnerModerationBody({ ...base, choice: "removeContent" })).toEqual({
      ok: true,
      body: { action: "remove_content", reason: null },
    });
    expect(learnerModerationBody({ ...base, choice: "unmute" }).ok && "unmute").toBe(
      "unmute",
    );
    expect(learnerModerationBody({ ...base, choice: "unban" })).toEqual({
      ok: true,
      body: { action: "unban", reason: null },
    });
  });
});

describe("communityRestriction", () => {
  test("no membership or an ordinary one has no restriction", () => {
    expect(communityRestriction(null, now)).toBeNull();
    expect(communityRestriction({ status: "active", muted: false }, now)).toBeNull();
  });

  test("a ban without an end date is a ban; with one, a suspension", () => {
    expect(communityRestriction({ status: "banned", bannedUntil: null }, now)).toEqual({
      kind: "banned",
    });
    expect(
      communityRestriction(
        { status: "banned", bannedUntil: "2026-03-08T00:00:00.000Z" },
        now,
      ),
    ).toEqual({ kind: "suspended", until: "2026-03-08T00:00:00.000Z" });
  });

  test("a suspension or mute that ran out is not shown", () => {
    expect(
      communityRestriction(
        { status: "banned", bannedUntil: "2026-02-28T00:00:00.000Z" },
        now,
      ),
    ).toBeNull();
    expect(
      communityRestriction(
        { status: "active", muted: true, mutedUntil: "2026-02-28T00:00:00.000Z" },
        now,
      ),
    ).toBeNull();
  });

  test("a mute is shown with its end date, if any", () => {
    expect(communityRestriction({ status: "active", muted: true }, now)).toEqual({
      kind: "muted",
      until: null,
    });
    expect(
      communityRestriction(
        { status: "active", muted: true, mutedUntil: "2026-03-02T00:00:00.000Z" },
        now,
      ),
    ).toEqual({ kind: "muted", until: "2026-03-02T00:00:00.000Z" });
  });
});

describe("commentComposerState", () => {
  test("a muted learner sees the restriction, a locked post the notice, else the composer", () => {
    expect(commentComposerState({ muted: true, commentsLocked: true })).toBe("muted");
    expect(commentComposerState({ muted: true, commentsLocked: false })).toBe("muted");
    expect(commentComposerState({ muted: false, commentsLocked: true })).toBe("locked");
    expect(commentComposerState({ muted: false, commentsLocked: false })).toBe("open");
    expect(commentComposerState({ muted: false, commentsLocked: undefined })).toBe("open");
  });

  test("whoever may lock a post still gets the composer on it, with a note", () => {
    expect(
      commentComposerState({ muted: false, commentsLocked: true, canModerate: true }),
    ).toBe("lockedModerator");
    expect(
      commentComposerState({ muted: false, commentsLocked: true, canModerate: false }),
    ).toBe("locked");
    expect(
      commentComposerState({ muted: false, commentsLocked: false, canModerate: true }),
    ).toBe("open");
    // A mute wins over moderation rights.
    expect(
      commentComposerState({ muted: true, commentsLocked: true, canModerate: true }),
    ).toBe("muted");
  });

  test("only the open and moderator states take comments and replies", () => {
    expect(composerAcceptsComments("open")).toBe(true);
    expect(composerAcceptsComments("lockedModerator")).toBe(true);
    expect(composerAcceptsComments("locked")).toBe(false);
    expect(composerAcceptsComments("muted")).toBe(false);
  });
});
