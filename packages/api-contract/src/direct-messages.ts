/**
 * Direct messages between community members (#988).
 *
 * Runtime helpers for the API and the storefront; no dependencies.
 */

/**
 * Who members may start a direct message with: anyone in the community, or
 * only the school's team. The team may always message anyone, and members can
 * always write back to the team.
 */
export const DIRECT_MESSAGE_POLICIES = ["everyone", "team"] as const;
export type DirectMessagePolicy = (typeof DIRECT_MESSAGE_POLICIES)[number];

/**
 * Why the viewer can't send a message in a conversation:
 * - `disabled`: the community has direct messages off.
 * - `restricted`: the viewer is banned, suspended or muted.
 * - `not_member`: the viewer isn't an active member (left, or never joined).
 * - `unavailable`: the other person left the community or is banned.
 * - `blocked_by_you`: the viewer blocked them; unblocking lets them write again.
 * - `blocked`: the other person blocked the viewer.
 * - `team_only`: members may only message the school's team.
 * - `not_visible`: the other person isn't in the member directory the viewer can see.
 */
export const DIRECT_MESSAGE_CANNOT_SEND_REASONS = [
  "disabled",
  "restricted",
  "not_member",
  "unavailable",
  "blocked_by_you",
  "blocked",
  "team_only",
  "not_visible",
] as const;
export type DirectMessageCannotSendReason =
  (typeof DIRECT_MESSAGE_CANNOT_SEND_REASONS)[number];

/** Longest conversation preview, in characters. */
export const DIRECT_MESSAGE_PREVIEW_LENGTH = 140;

/** How often an open conversation looks for new messages. */
export const DIRECT_MESSAGE_THREAD_POLL_MS = 10_000;

/** How often the dashboard refreshes the unread count. */
export const DIRECT_MESSAGE_UNREAD_POLL_MS = 60_000;

type TextNode = { type?: unknown; text?: unknown; content?: unknown };

/** Block nodes whose text starts on a new line in the preview. */
const BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "listItem",
  "blockquote",
  "bulletList",
  "orderedList",
]);

/**
 * A message's text on one line, cut to `max` characters with an ellipsis:
 * the text of a rich-text document, or the plain text as is.
 */
export function directMessagePreview(
  content: string,
  max: number = DIRECT_MESSAGE_PREVIEW_LENGTH,
): string {
  let text = content;
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === "object" && (parsed as TextNode).type === "doc") {
      const parts: string[] = [];
      const visit = (node: unknown, depth: number) => {
        if (!node || typeof node !== "object" || depth > 64) return;
        const record = node as TextNode;
        if (typeof record.text === "string") parts.push(record.text);
        if (Array.isArray(record.content)) {
          for (const child of record.content) visit(child, depth + 1);
        }
        if (typeof record.type === "string" && BLOCK_TYPES.has(record.type))
          parts.push(" ");
      };
      visit(parsed, 0);
      text = parts.join("");
    }
  } catch {
    // Plain text.
  }
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  return `${line.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
