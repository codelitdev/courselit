import { blockDefaults } from "@frontlit/page-builder/schema";

type JsonRecord = Record<string, unknown>;

/** Defaults that choose a look, which a block may keep. */
const STYLE_SETTINGS = new Set([
  "alignment",
  "contentAlignment",
  "headerAlignment",
  "linkAlignment",
  "layout",
  "aspectRatio",
  "objectFit",
  "contentType",
  "direction",
  "itemBorderStyle",
  "verticalPadding",
]);

function isDoc(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && (value as JsonRecord).type === "doc"
  );
}

/**
 * The page builder fills a setting a block lacks from its default, and its
 * defaults are sample copy ("Read the docs", sample cards). An explicit blank
 * for each of those keeps copy the school didn't write off its pages. Spread
 * the block's own settings over it.
 */
export function blankSampleCopy(blockName: string): JsonRecord {
  const defaults = (blockDefaults as Record<string, JsonRecord | undefined>)[blockName] ?? {};
  const out: JsonRecord = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (STYLE_SETTINGS.has(key)) continue;
    if (typeof value === "string" && value) out[key] = "";
    else if (Array.isArray(value) && value.length > 0) out[key] = [];
    else if (isDoc(value)) out[key] = { type: "doc", content: [] };
  }
  // The site fills a missing copyright from the school's name.
  if (blockName === "footer") delete out.copyrightText;
  return out;
}

/** A block to store, with a blank for each sample text its settings leave out. */
export function withoutSampleCopy<T extends { name: string; settings?: JsonRecord }>(
  block: T,
): T {
  const blanks = blankSampleCopy(block.name);
  if (Object.keys(blanks).every((key) => block.settings?.[key] !== undefined)) return block;
  return { ...block, settings: { ...blanks, ...block.settings } };
}
