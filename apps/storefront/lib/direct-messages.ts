import {
  DIRECT_MESSAGE_CANNOT_SEND_REASONS,
  type DirectMessageCannotSendReason,
} from "@courselit/api-contract/direct-messages";

/** A message in a conversation, as the API returns it. */
export type DirectMessage = {
  id: string;
  fromMe: boolean;
  content: string;
  removed: boolean;
  createdAt: string;
};

function withQuery(path: string, params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

export function conversationsPath(options: { limit?: number; cursor?: string } = {}) {
  return withQuery("/api/v1/learner/conversations", options);
}

export const UNREAD_MESSAGES_PATH = "/api/v1/learner/unread-messages";

export function conversationPath(conversationId: string) {
  return `/api/v1/learner/conversations/${encodeURIComponent(conversationId)}`;
}

export function conversationMessagesPath(
  conversationId: string,
  options: { limit?: number; cursor?: string } = {},
) {
  return withQuery(`${conversationPath(conversationId)}/messages`, options);
}

export function conversationReadPath(conversationId: string) {
  return `${conversationPath(conversationId)}/read`;
}

export function reportDirectMessagePath(messageId: string) {
  return `/api/v1/learner/direct-messages/${encodeURIComponent(messageId)}/report`;
}

/** Blocking is a PUT, unblocking a DELETE, on the same path. */
export function blockMemberRequest(memberId: string, block: boolean) {
  return {
    path: `/api/v1/learner/blocked-members/${encodeURIComponent(memberId)}`,
    method: block ? "PUT" : "DELETE",
  } as const;
}

/** The conversation's page in the dashboard. */
export function conversationHref(conversationId: string) {
  return `/dashboard/messages/${encodeURIComponent(conversationId)}`;
}

/**
 * Messages in reading order, oldest first, without repeats. The API pages
 * newest first, and polling brings back messages already shown; a message
 * seen again replaces the older copy (it may have been removed since).
 */
export function mergeMessages(
  current: readonly DirectMessage[],
  incoming: readonly DirectMessage[],
): DirectMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

/** The reason the API gave for refusing to send, if it is one the page explains. */
export function cannotSendReasonOf(
  value: unknown,
): DirectMessageCannotSendReason | null {
  return typeof value === "string" &&
    (DIRECT_MESSAGE_CANNOT_SEND_REASONS as readonly string[]).includes(value)
    ? (value as DirectMessageCannotSendReason)
    : null;
}

/** The unread count for the sidebar badge: nothing at zero, "99+" past 99. */
export function unreadBadge(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}
