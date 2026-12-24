/**
 * Longest post or comment body, in characters of the stored string (the
 * editor's JSON document). Clients check it before sending.
 */
export const COMMUNITY_CONTENT_MAX_LENGTH = 20_000;

/** Deepest nesting of a rich-text document that is read. */
const MAX_RICH_TEXT_DEPTH = 64;

type RichTextRecord = Record<string, unknown>;

/** A stored rich-text document whose nodes all have the shape readers expect. */
export type CleanRichTextDoc = { type: "doc"; content: CleanRichTextNode[] };
export type CleanRichTextNode = {
  type: string;
  text?: string;
  attrs?: RichTextRecord;
  marks?: Array<{ type: string; attrs?: RichTextRecord }>;
  content?: CleanRichTextNode[];
  [key: string]: unknown;
};

function isRecord(value: unknown): value is RichTextRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The document in `content`, or null when it is plain text. */
function richTextDoc(
  content: string,
): (RichTextRecord & { content: unknown[] }) | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (isRecord(parsed) && parsed.type === "doc" && Array.isArray(parsed.content)) {
      return parsed as RichTextRecord & { content: unknown[] };
    }
  } catch {
    // Plain text.
  }
  return null;
}

function isMark(mark: unknown): boolean {
  return (
    isRecord(mark) &&
    typeof mark.type === "string" &&
    (mark.attrs == null || isRecord(mark.attrs))
  );
}

function isWellFormedNode(node: unknown, depth: number): boolean {
  if (depth > MAX_RICH_TEXT_DEPTH || !isRecord(node)) return false;
  if (typeof node.type !== "string") return false;
  if ((node.type === "text" || node.text != null) && typeof node.text !== "string") {
    return false;
  }
  if (node.attrs != null && !isRecord(node.attrs)) return false;
  if (node.marks != null && !(Array.isArray(node.marks) && node.marks.every(isMark))) {
    return false;
  }
  if (node.content == null) return true;
  return (
    Array.isArray(node.content) &&
    node.content.every((child) => isWellFormedNode(child, depth + 1))
  );
}

/**
 * Whether content can be saved: plain text, or a document made only of nodes
 * and marks with a type. It doesn't check which types an editor offers.
 */
export function isWellFormedCommunityContent(content: string): boolean {
  const doc = richTextDoc(content);
  return !doc || doc.content.every((node) => isWellFormedNode(node, 1));
}

/** Attributes older blocks link or load from; the editor checks them only on
 * the way in, so they are checked here before the block is drawn. */
const BLOCK_URL_ATTRS: Record<string, string> = {
  button: "href",
  card: "href",
  webPreview: "url",
  h5p: "src",
};

function isBlockUrl(type: string, value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== "string") return false;
  if (type === "h5p")
    return /^https:\/\/(?:[a-z0-9-]+\.)*h5p\.(?:com|org)\//i.test(value);
  return /^(?:https?:\/\/|mailto:|#|\/(?![/\\]))/i.test(value);
}

function cleanAttrs(type: string, attrs: RichTextRecord): RichTextRecord {
  const name = Object.hasOwn(BLOCK_URL_ATTRS, type) ? BLOCK_URL_ATTRS[type]! : null;
  return name && !isBlockUrl(type, attrs[name]) ? { ...attrs, [name]: null } : attrs;
}

function cleanNode(node: unknown, depth: number): CleanRichTextNode[] {
  if (depth > MAX_RICH_TEXT_DEPTH || !isRecord(node)) return [];
  const { type, text, attrs, marks, content, ...rest } = node;
  if (typeof type !== "string" || (type === "text" && typeof text !== "string"))
    return [];
  return [
    {
      ...rest,
      type,
      ...(typeof text === "string" ? { text } : {}),
      ...(isRecord(attrs) ? { attrs: cleanAttrs(type, attrs) } : {}),
      ...(Array.isArray(marks)
        ? { marks: marks.filter(isMark) as CleanRichTextNode["marks"] }
        : {}),
      ...(Array.isArray(content)
        ? { content: content.flatMap((child) => cleanNode(child, depth + 1)) }
        : {}),
    },
  ];
}

/**
 * The document in stored content without the parts that have no readable
 * shape, or null when the content is plain text. Well-formed documents come
 * back equal to what was stored.
 */
export function readCommunityDoc(content: string): CleanRichTextDoc | null {
  const doc = richTextDoc(content);
  if (!doc) return null;
  return {
    ...doc,
    type: "doc",
    content: doc.content.flatMap((node) => cleanNode(node, 1)),
  };
}

/** The document's text, one line per block, for when it can't be drawn. */
export function communityDocText(doc: CleanRichTextDoc): string {
  const parts: string[] = [];
  const visit = (node: CleanRichTextNode) => {
    if (node.type === "hardBreak") parts.push("\n");
    if (node.text) parts.push(node.text);
    for (const child of node.content ?? []) visit(child);
    if (node.type === "paragraph" || node.type === "heading") parts.push("\n");
  };
  for (const node of doc.content) visit(node);
  return parts.join("").trim();
}

/** Addresses of the images a document shows, for checking where they are from. */
export function communityImageUrls(content: string): string[] {
  const doc = readCommunityDoc(content);
  if (!doc) return [];
  const urls = new Set<string>();
  const visit = (node: CleanRichTextNode) => {
    const url =
      node.type === "image"
        ? node.attrs?.src
        : node.type === "webPreview"
          ? node.attrs?.image
          : null;
    if (typeof url === "string" && url) urls.add(url);
    for (const child of node.content ?? []) visit(child);
  };
  for (const node of doc.content) visit(node);
  return [...urls];
}
