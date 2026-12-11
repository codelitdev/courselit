import { describe, expect, it } from "bun:test";
import { COMMUNITY_CONTENT_MAX_LENGTH } from "@courselit/api-contract/community-content";
import { assertCommunityContentFits } from "./community-content";
import { RequestError } from "./request-json";

describe("assertCommunityContentFits", () => {
  it("accepts content up to the limit", () => {
    expect(() =>
      assertCommunityContentFits("x".repeat(COMMUNITY_CONTENT_MAX_LENGTH)),
    ).not.toThrow();
  });

  it("throws content_too_long past the limit", () => {
    try {
      assertCommunityContentFits("x".repeat(COMMUNITY_CONTENT_MAX_LENGTH + 1));
      throw new Error("expected a throw");
    } catch (caught) {
      expect(caught).toBeInstanceOf(RequestError);
      expect((caught as RequestError).reason).toBe("content_too_long");
    }
  });
});
