import { COMMUNITY_CONTENT_MAX_LENGTH } from "@courselit/api-contract/community-content";
import { RequestError } from "./request-json";

/**
 * Throws the error the API would give a post or comment body over the limit,
 * before it is sent, so the composer shows "too long" instead of a generic
 * validation message. Callers' catch blocks translate it like any API error.
 */
export function assertCommunityContentFits(content: string): void {
  if (content.trim().length > COMMUNITY_CONTENT_MAX_LENGTH) {
    throw new RequestError("Content is too long.", 400, {
      code: "validation_failed",
      reason: "content_too_long",
    });
  }
}
