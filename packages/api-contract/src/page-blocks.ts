/**
 * Page-builder blocks that CourseLit doesn't offer. They ship with the page
 * builder but talk to backends CourseLit doesn't have (lead capture, support
 * tickets), so on a CourseLit page they would look like they worked while
 * saving nothing. The "Newsletter signup" block collects emails instead.
 */
export const UNAVAILABLE_PAGE_BLOCKS: readonly string[] = ["email-form", "support-form"];

/**
 * Whether a page block is an Embed that puts its own HTML and scripts in the
 * page, rather than showing a URL in a frame. Anything not known to be a URL
 * embed counts as code.
 */
export function isCodeEmbed(block: {
  name: string;
  settings?: Record<string, unknown> | null;
}): boolean {
  if (block.name !== "embed") return false;
  const contentType = block.settings?.contentType;
  return contentType !== undefined && contentType !== null && contentType !== "url";
}
