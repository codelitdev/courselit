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

/** Blocks a page can be saved with: the page builder's, then CourseLit's own. */
const PAGE_BLOCK_NAMES: ReadonlySet<string> = new Set([
  "header",
  "footer",
  "hero",
  "content",
  "rich-text",
  "featured",
  "grid",
  "media",
  "marquee",
  "pricing",
  "faq",
  "banner",
  "embed",
  "code-snippet",
  "data-slot",
  "content-feed",
  "newsletter-signup",
  "courselit-product",
  "courselit-community",
  "courselit-product-curriculum",
  "courselit-home-hero",
  "courselit-home-offers",
]);

export function isPageBlockName(name: string): boolean {
  return PAGE_BLOCK_NAMES.has(name);
}
