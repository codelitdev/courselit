/**
 * A post's loaded comments, kept in the API's thread order: each top-level
 * comment followed by every reply under it. These helpers change the loaded
 * list in place of reloading it, so a new comment shows where it belongs even
 * on a thread of thousands.
 */

export type ThreadComment = {
  id: string;
  parentCommentId: string | null;
  deletedAt?: string | null;
};

/** Index just past the thread (top-level comment and its replies) holding `index`. */
function threadEnd<T extends ThreadComment>(
  items: ReadonlyArray<T>,
  index: number,
): number {
  let end = index + 1;
  while (end < items.length && items[end]!.parentCommentId) end += 1;
  return end;
}

/**
 * The list with `comment` added: a reply goes at the end of its parent's
 * thread, a top-level comment at the end. A comment already in the list is
 * replaced instead. A reply whose parent isn't loaded goes at the end.
 */
export function insertComment<T extends ThreadComment>(
  items: ReadonlyArray<T>,
  comment: T,
): T[] {
  if (items.some((item) => item.id === comment.id)) {
    return items.map((item) => (item.id === comment.id ? comment : item));
  }
  const parentIndex = comment.parentCommentId
    ? items.findIndex((item) => item.id === comment.parentCommentId)
    : -1;
  if (parentIndex === -1) return [...items, comment];
  const end = threadEnd(items, parentIndex);
  return [...items.slice(0, end), comment, ...items.slice(end)];
}

/**
 * Joins a newly fetched page to the loaded comments. `after` appends a later
 * page, `before` puts an earlier one ahead, `replace` starts over. Comments
 * in the page win over loaded copies (e.g. one added locally that the page
 * now holds at its real place).
 */
export function mergeCommentPage<T extends ThreadComment>(
  current: ReadonlyArray<T>,
  page: ReadonlyArray<T>,
  mode: "after" | "before" | "replace",
): T[] {
  if (mode === "replace") return [...page];
  const fetched = new Set(page.map((item) => item.id));
  const kept = current.filter((item) => !fetched.has(item.id));
  return mode === "after" ? [...kept, ...page] : [...page, ...kept];
}

/**
 * The list after `id` is deleted. A comment that still has replies stays as a
 * "deleted" placeholder, as the API shows it; one without replies goes, and so
 * does a deleted parent left with no replies.
 */
export function removeComment<T extends ThreadComment>(
  items: ReadonlyArray<T>,
  id: string,
  deletedAt: string,
): T[] {
  const target = items.find((item) => item.id === id);
  if (!target) return [...items];
  if (items.some((item) => item.parentCommentId === id)) {
    return items.map((item) => (item.id === id ? { ...item, deletedAt } : item));
  }
  const remaining = items.filter((item) => item.id !== id);
  const parentId = target.parentCommentId;
  const parent = parentId ? remaining.find((item) => item.id === parentId) : undefined;
  if (parent?.deletedAt) return removeComment(remaining, parent.id, parent.deletedAt);
  return remaining;
}

/** The comment id a page's URL fragment names, if any ("#cmt_x" → "cmt_x"). */
export function commentIdFromHash(hash: string): string | null {
  const value = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
