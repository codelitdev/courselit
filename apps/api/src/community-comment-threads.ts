/**
 * Thread order for a post's comments: top-level comments oldest first, each
 * followed by every reply under it (replies to replies included), oldest
 * first. Pages hold whole threads, so a reply never lands pages away from the
 * comment it answers.
 */

export type CommentThreadRow = {
  id: string;
  parentCommentId: string | null;
  createdAt: Date;
};

export type ThreadKey = { date: Date; id: string };

function compareRows(a: ThreadKey, b: ThreadKey) {
  const byDate = a.date.getTime() - b.date.getTime();
  if (byDate !== 0) return byDate;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const keyOf = (row: CommentThreadRow): ThreadKey => ({
  date: row.createdAt,
  id: row.id,
});

/** The top-level comment each comment sits under (itself for a top-level one). */
export function commentRoots(
  rows: ReadonlyArray<CommentThreadRow>,
): Map<string, string> {
  const parentOf = new Map(rows.map((row) => [row.id, row.parentCommentId]));
  const roots = new Map<string, string>();
  for (const row of rows) {
    const path = new Set<string>();
    let id = row.id;
    let parent = parentOf.get(id) ?? null;
    // A comment whose root is known ends the walk, so each one is visited
    // once however deep the replies go. A missing parent ends it; a cycle
    // (never written, but cheap to guard) does too.
    while (!roots.has(id) && parent && parentOf.has(parent) && !path.has(parent)) {
      path.add(id);
      id = parent;
      parent = parentOf.get(id) ?? null;
    }
    const root = roots.get(id) ?? id;
    roots.set(id, root);
    for (const visited of path) roots.set(visited, root);
  }
  return roots;
}

/**
 * One page of threads. Without a position it is the first page. `after`
 * starts after that top-level comment, `before` ends just before it, and
 * `anchorId` starts at the thread holding that comment (an unknown id gives
 * the first page). `ids` is every comment on the page in thread order.
 */
export function commentThreadPage(
  rows: ReadonlyArray<CommentThreadRow>,
  options: {
    limit: number;
    after?: ThreadKey | null;
    before?: ThreadKey | null;
    anchorId?: string | null;
  },
): { ids: string[]; next: ThreadKey | null; previous: ThreadKey | null } {
  const roots = commentRoots(rows);
  const tops = rows
    .filter((row) => roots.get(row.id) === row.id)
    .sort((a, b) => compareRows(keyOf(a), keyOf(b)));
  const replies = new Map<string, CommentThreadRow[]>();
  for (const row of rows) {
    const root = roots.get(row.id)!;
    if (root === row.id) continue;
    const list = replies.get(root) ?? [];
    list.push(row);
    replies.set(root, list);
  }
  for (const list of replies.values()) {
    list.sort((a, b) => compareRows(keyOf(a), keyOf(b)));
  }

  const limit = Math.max(1, options.limit);
  let start = 0;
  const anchorRoot = options.anchorId ? roots.get(options.anchorId) : undefined;
  if (anchorRoot) {
    start = Math.max(
      0,
      tops.findIndex((row) => row.id === anchorRoot),
    );
  } else if (options.before) {
    const before = options.before;
    const end = tops.findIndex((row) => compareRows(keyOf(row), before) >= 0);
    const stop = end === -1 ? tops.length : end;
    start = Math.max(0, stop - limit);
    const page = tops.slice(start, stop);
    return pageResult(page, replies, start > 0, stop < tops.length);
  } else if (options.after) {
    const after = options.after;
    const index = tops.findIndex((row) => compareRows(keyOf(row), after) > 0);
    start = index === -1 ? tops.length : index;
  }
  const page = tops.slice(start, start + limit);
  return pageResult(page, replies, start > 0, start + limit < tops.length);
}

function pageResult(
  page: ReadonlyArray<CommentThreadRow>,
  replies: ReadonlyMap<string, ReadonlyArray<CommentThreadRow>>,
  hasPrevious: boolean,
  hasNext: boolean,
) {
  const ids: string[] = [];
  for (const top of page) {
    ids.push(top.id);
    for (const reply of replies.get(top.id) ?? []) ids.push(reply.id);
  }
  const first = page[0];
  const last = page.at(-1);
  return {
    ids,
    next: hasNext && last ? keyOf(last) : null,
    previous: hasPrevious && first ? keyOf(first) : null,
  };
}
