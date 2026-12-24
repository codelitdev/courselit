/**
 * @mentions in community posts, comments and replies.
 *
 * A mention is stored in the rich text as the text `@Name` with a link mark
 * whose href is the member's profile page, `/dashboard/members/<profileId>`.
 * The profile id is a school account's public id, so the mention survives a
 * rename: readers are shown the member's current name (see `renderMentions`),
 * and the stored name is only a fallback.
 *
 * Plain-text content (written through the API) may use the token
 * `@[Name](profileId)` instead.
 *
 * Runtime helpers for the API and the storefront; no dependencies.
 */

export const MENTION_HREF_PREFIX = "/dashboard/members/";

/** Mentions read from one post or comment; any more are ignored. */
export const MAX_MENTIONS_PER_CONTENT = 20;

/** How many people the @ picker suggests at most. */
export const MENTION_SUGGESTIONS_LIMIT = 8;

const PROFILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MENTION_HREF = /^\/dashboard\/members\/([A-Za-z0-9_-]{1,64})$/;
const MENTION_TOKEN = /@\[([^\]\n]{1,100})\]\(([A-Za-z0-9_-]{1,64})\)/g;

/** A mentioned member as a reader sees them. */
export type MentionedMember = {
  /** Profile id (the school account's public id). */
  id: string;
  /** Current display name. */
  name: string;
  /** Whether the reader may open the member's profile page. */
  profileVisible: boolean;
};

export type MentionMark = { type: string; attrs?: Record<string, unknown> };
export type MentionNode = {
  type?: string;
  text?: string;
  marks?: MentionMark[];
  content?: MentionNode[];
  [key: string]: unknown;
};
export type MentionDoc = { type: "doc"; content: MentionNode[] };

export function isMentionProfileId(value: unknown): value is string {
  return typeof value === "string" && PROFILE_ID.test(value);
}

export function mentionHref(profileId: string): string {
  return `${MENTION_HREF_PREFIX}${profileId}`;
}

/** The profile id a mention link points at, or null for any other link. */
export function mentionProfileIdFromHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  return MENTION_HREF.exec(href)?.[1] ?? null;
}

function mentionLinkId(node: MentionNode): string | null {
  if (!node || typeof node !== "object" || node.type !== "text" || typeof node.text !== "string") return null;
  if (!node.text.startsWith("@")) return null;
  if (!Array.isArray(node.marks)) return null;
  for (const mark of node.marks) {
    if (mark?.type !== "link") continue;
    const id = mentionProfileIdFromHref(mark.attrs?.href);
    if (id) return id;
  }
  return null;
}

function parseDoc(content: string): MentionDoc | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { type?: unknown }).type === "doc" &&
      Array.isArray((parsed as { content?: unknown }).content)
    ) {
      return parsed as MentionDoc;
    }
  } catch {
    // Plain text.
  }
  return null;
}

/**
 * The profile ids mentioned in a post's or comment's stored content, in
 * order, without repeats, and at most `MAX_MENTIONS_PER_CONTENT`.
 */
export function extractMentionIds(content: string | null | undefined): string[] {
  if (!content) return [];
  const ids: string[] = [];
  const add = (id: string) => {
    if (ids.length < MAX_MENTIONS_PER_CONTENT && !ids.includes(id)) ids.push(id);
  };
  const doc = parseDoc(content);
  if (doc) {
    const visit = (node: MentionNode, depth: number) => {
      if (!node || typeof node !== "object" || depth > 64) return;
      const id = mentionLinkId(node);
      if (id) add(id);
      if (Array.isArray(node.content)) {
        for (const child of node.content) visit(child, depth + 1);
      }
    };
    for (const node of doc.content) visit(node, 0);
    return ids;
  }
  for (const match of content.matchAll(MENTION_TOKEN)) add(match[2]!);
  return ids;
}

/** A text node holding a mention, as the editor inserts it. */
export function mentionTextNode(member: { id: string; name: string }): MentionNode {
  return {
    type: "text",
    text: `@${member.name}`,
    marks: [{ type: "link", attrs: { href: mentionHref(member.id) } }],
  };
}

/**
 * Turns plain text with `@[Name](profileId)` tokens into a document whose
 * mentions are links, one paragraph per line. Null when there is no token,
 * so plain text without mentions keeps rendering as it did.
 */
export function plainTextMentionDoc(text: string): MentionDoc | null {
  if (!new RegExp(MENTION_TOKEN.source).test(text)) return null;
  const paragraphs = text.split("\n").map((line): MentionNode => {
    const content: MentionNode[] = [];
    let last = 0;
    for (const match of line.matchAll(MENTION_TOKEN)) {
      if (match.index! > last) {
        content.push({ type: "text", text: line.slice(last, match.index) });
      }
      content.push(mentionTextNode({ id: match[2]!, name: match[1]! }));
      last = match.index! + match[0].length;
    }
    if (last < line.length) content.push({ type: "text", text: line.slice(last) });
    return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
  });
  return { type: "doc", content: paragraphs };
}

/**
 * The document a reader sees: each mention shows the member's current name,
 * in bold, linked to their profile when the reader may open it. A mention of
 * someone the API did not return (an unknown or removed account) keeps the
 * stored name, in bold, without a link. Other content is left as it is.
 */
export function renderMentions<T extends MentionDoc>(
  doc: T,
  members: readonly MentionedMember[],
): T {
  const byId = new Map(members.map((member) => [member.id, member]));
  const visit = (node: MentionNode): MentionNode => {
    const id = mentionLinkId(node);
    if (id) {
      const member = byId.get(id);
      const others = (node.marks ?? []).filter(
        (mark) => mark && mark.type !== "link" && mark.type !== "bold",
      );
      const marks: MentionMark[] = [{ type: "bold" }, ...others];
      if (member?.profileVisible) {
        marks.push({ type: "link", attrs: { href: mentionHref(member.id) } });
      }
      return { ...node, text: member ? `@${member.name}` : node.text, marks };
    }
    if (Array.isArray(node?.content)) {
      return { ...node, content: node.content.map(visit) };
    }
    return node;
  };
  return { ...doc, content: doc.content.map(visit) };
}
