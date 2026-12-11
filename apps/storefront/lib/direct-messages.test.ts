import { describe, expect, it } from "bun:test";
import {
  blockMemberRequest,
  cannotSendReasonOf,
  conversationHref,
  conversationMessagesPath,
  conversationsPath,
  type DirectMessage,
  mergeMessages,
  unreadBadge,
} from "./direct-messages";

const message = (
  id: string,
  createdAt: string,
  overrides: Partial<DirectMessage> = {},
) => ({
  id,
  fromMe: false,
  content: id,
  removed: false,
  createdAt,
  ...overrides,
});

describe("direct message helpers", () => {
  it("builds the API paths", () => {
    expect(conversationsPath()).toBe("/api/v1/learner/conversations");
    expect(conversationsPath({ limit: 20, cursor: "abc" })).toBe(
      "/api/v1/learner/conversations?limit=20&cursor=abc",
    );
    expect(conversationMessagesPath("cnv 1", { limit: 30 })).toBe(
      "/api/v1/learner/conversations/cnv%201/messages?limit=30",
    );
    expect(blockMemberRequest("cnt_1", true)).toEqual({
      path: "/api/v1/learner/blocked-members/cnt_1",
      method: "PUT",
    });
    expect(blockMemberRequest("cnt_1", false).method).toBe("DELETE");
    expect(conversationHref("cnv_1")).toBe("/dashboard/messages/cnv_1");
  });

  it("merges pages and polls into reading order without repeats", () => {
    const shown = [
      message("b", "2026-03-01T00:02:00.000Z"),
      message("c", "2026-03-01T00:03:00.000Z"),
    ];
    // A poll brings the newest page back, newest first, with one new message
    // and one that a moderator removed since.
    const polled = [
      message("d", "2026-03-01T00:04:00.000Z"),
      message("c", "2026-03-01T00:03:00.000Z", { removed: true, content: "" }),
    ];
    const merged = mergeMessages(shown, polled);
    expect(merged.map((item) => item.id)).toEqual(["b", "c", "d"]);
    expect(merged[1]).toMatchObject({ removed: true });
    // An older page goes on top.
    expect(
      mergeMessages(merged, [message("a", "2026-03-01T00:01:00.000Z")]).map(
        (item) => item.id,
      ),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("knows the reasons it can explain", () => {
    expect(cannotSendReasonOf("blocked")).toBe("blocked");
    expect(cannotSendReasonOf("team_only")).toBe("team_only");
    expect(cannotSendReasonOf("report_exists")).toBeNull();
    expect(cannotSendReasonOf(undefined)).toBeNull();
  });

  it("shows the unread count on the badge", () => {
    expect(unreadBadge(0)).toBeNull();
    expect(unreadBadge(3)).toBe("3");
    expect(unreadBadge(120)).toBe("99+");
  });
});
