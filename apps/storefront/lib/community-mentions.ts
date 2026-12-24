import {
  communityDocText,
  readCommunityDoc,
} from "@courselit/api-contract/community-content";
import {
  type MentionDoc,
  type MentionedMember,
  type MentionNode,
  mentionHref,
  plainTextMentionDoc,
  renderMentions,
} from "@courselit/api-contract/community-mentions";
import type { TextEditorContent } from "@frontlit/text-editor";
import type { EditorState, Transaction } from "@tiptap/pm/state";

export type { MentionedMember };

/** Longest text after `@` that still counts as a name being typed. */
const MAX_QUERY_LENGTH = 40;

/**
 * The name being typed after an `@` that ends `textBefore` (the text of the
 * block before the caret), or null. The `@` must start the block or follow a
 * space or an opening bracket, so an email address does not open the picker.
 * A name may have one space in it ("@Carol C"), so full names can be typed.
 */
export function findMentionQuery(
  textBefore: string,
): { query: string; length: number } | null {
  const match = /(?:^|[\s([{"'])@([\p{L}\p{N}_.'-]*(?: [\p{L}\p{N}_.'-]*)?)$/u.exec(
    textBefore,
  );
  if (!match) return null;
  const query = match[1]!;
  if (query.length > MAX_QUERY_LENGTH) return null;
  return { query, length: query.length + 1 };
}

/**
 * Replaces the typed `@name` (`from` to `to`) with a mention of `member`,
 * followed by a space. Null when the editor has no links (the mention is a
 * link to the member's profile).
 */
export function insertMention(
  state: EditorState,
  range: { from: number; to: number },
  member: { id: string; name: string },
): Transaction | null {
  const link = state.schema.marks.link;
  if (!link) return null;
  const text = `@${member.name}`;
  const tr = state.tr.replaceWith(
    range.from,
    range.to,
    state.schema.text(text, [link.create({ href: mentionHref(member.id) })]),
  );
  tr.insertText(" ", range.from + text.length);
  tr.setStoredMarks([]);
  return tr;
}

/** Blocks that load something from another site when they are shown. */
const REMOTE_BLOCKS = new Set(["image", "webPreview", "h5p"]);

function withoutRemoteBlocks(nodes: MentionNode[]): MentionNode[] {
  return nodes
    .filter((node) => !node.type || !REMOTE_BLOCKS.has(node.type))
    .map((node) =>
      node.content ? { ...node, content: withoutRemoteBlocks(node.content) } : node,
    );
}

/**
 * The rich text to show for a post's or comment's stored content, with its
 * mentions showing current names (see `renderMentions`). Plain text with
 * `@[Name](id)` tokens becomes rich text; other plain text gives null, for
 * the caller to show as text. Parts of a document without a readable shape are
 * left out. Direct messages hold text only (`textOnly`).
 */
export function communityContentForReaders(
  value: string,
  mentions: readonly MentionedMember[] = [],
  options: { textOnly?: boolean } = {},
): TextEditorContent | null {
  const doc: MentionDoc | null = readCommunityDoc(value) ?? plainTextMentionDoc(value);
  if (!doc) return null;
  if (options.textOnly) doc.content = withoutRemoteBlocks(doc.content);
  return renderMentions(doc, mentions) as TextEditorContent;
}

/** Stored content as plain text, for when its rich text can't be drawn. */
export function communityContentText(value: string): string {
  const doc = readCommunityDoc(value);
  return doc ? communityDocText(doc) : value;
}
