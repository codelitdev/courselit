import type { WidgetInstance } from "@frontlit/page-builder/models";

/** Reads a block's media like the page builder's `getMediaUrl`, which can't be
 * used here: it only runs in the browser, and pages are built on the server. */
function mediaUrl(media: unknown): string {
  if (typeof media === "string") return media.trim();
  if (!media || typeof media !== "object") return "";
  const { url, file, src } = media as Record<string, unknown>;
  const found = url ?? file ?? src;
  return typeof found === "string" ? found.trim() : "";
}

/** Whether a block has something to show visitors. A Media block with no image
 * or video would otherwise leave them an empty grey box. */
export function hasVisitorContent(instance: WidgetInstance): boolean {
  if (instance.name !== "media") return true;
  const { media, youtubeLink } = instance.settings ?? {};
  return Boolean(
    mediaUrl(media) || (typeof youtubeLink === "string" && youtubeLink.trim()),
  );
}

/** Whether a page has a Community block, which shows the school's community. */
export function hasCommunityBlock(
  layout: readonly Pick<WidgetInstance, "name">[] | null | undefined,
): boolean {
  return Boolean(layout?.some((instance) => instance.name === "courselit-community"));
}
