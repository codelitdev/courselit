import { getMediaUrl, type WidgetInstance } from "@frontlit/page-builder/models";

/** Whether a block has something to show visitors. A Media block with no image
 * or video would otherwise leave them an empty grey box. */
export function hasVisitorContent(instance: WidgetInstance): boolean {
  if (instance.name !== "media") return true;
  const { media, youtubeLink } = instance.settings ?? {};
  return Boolean(
    getMediaUrl(media) || (typeof youtubeLink === "string" && youtubeLink.trim()),
  );
}
