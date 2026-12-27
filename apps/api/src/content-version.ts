import { createPlatformError, type PlatformError } from "@codelitdev/platform";

/**
 * The answer to a write whose `expectedContentVersion` is no longer the
 * stored `contentVersion`: someone changed the content since it was read.
 * Shared by lessons, website pages and blog posts.
 */
export function contentVersionConflict(currentVersion: number | null): {
  ok: false;
  error: PlatformError;
} {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: {
        reason: "content_version_mismatch",
        ...(currentVersion === null ? {} : { contentVersion: currentVersion }),
      },
    }),
  };
}
