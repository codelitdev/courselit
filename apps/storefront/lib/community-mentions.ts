import {
  type MentionDoc,
  type MentionedMember,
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

function parseDoc(value: string): MentionDoc | null {
  try {
    const parsed: unknown = JSON.parse(value);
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
 * The rich text to show for a post's or comment's stored content, with its
 * mentions showing current names (see `renderMentions`). Plain text with
 * `@[Name](id)` tokens becomes rich text; other plain text gives null, for
 * the caller to show as text.
 */
export function communityContentForReaders(
  value: string,
  mentions: readonly MentionedMember[] = [],
): TextEditorContent | null {
  const doc = parseDoc(value) ?? plainTextMentionDoc(value);
  if (!doc) return null;
  return renderMentions(doc, mentions) as TextEditorContent;
}
