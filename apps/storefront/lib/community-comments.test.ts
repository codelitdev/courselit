import { describe, expect, it } from "bun:test";
import {
  commentIdFromHash,
  insertComment,
  mergeCommentPage,
  removeComment,
} from "./community-comments";

const c = (
  id: string,
  parentCommentId: string | null = null,
  deletedAt: string | null = null,
) => ({
  id,
  parentCommentId,
  deletedAt,
});
const ids = (items: ReadonlyArray<{ id: string }>) => items.map((item) => item.id);

// a (a1, a1x), b (b1), c
const thread = [c("a"), c("a1", "a"), c("a1x", "a1"), c("b"), c("b1", "b"), c("c")];

describe("insertComment", () => {
  it("adds a top-level comment at the end", () => {
    expect(ids(insertComment(thread, c("d")))).toEqual([
      "a",
      "a1",
      "a1x",
      "b",
      "b1",
      "c",
      "d",
    ]);
  });

  it("puts a reply at the end of its parent's thread, also for replies to replies", () => {
    expect(ids(insertComment(thread, c("a2", "a")))).toEqual([
      "a",
      "a1",
      "a1x",
      "a2",
      "b",
      "b1",
      "c",
    ]);
    expect(ids(insertComment(thread, c("a1y", "a1")))).toEqual([
      "a",
      "a1",
      "a1x",
      "a1y",
      "b",
      "b1",
      "c",
    ]);
    expect(ids(insertComment(thread, c("c1", "c")))).toEqual([
      "a",
      "a1",
      "a1x",
      "b",
      "b1",
      "c",
      "c1",
    ]);
  });

  it("appends a reply whose parent isn't loaded, and replaces a known comment", () => {
    expect(ids(insertComment(thread, c("z1", "z")))).toEqual([...ids(thread), "z1"]);
    const updated = insertComment(thread, { ...c("b"), deletedAt: "now" });
    expect(updated).toHaveLength(thread.length);
    expect(updated[3]!.deletedAt).toBe("now");
  });
});

describe("mergeCommentPage", () => {
  it("appends later pages, dropping local copies the page now holds", () => {
    const local = insertComment(thread.slice(0, 3), c("new"));
    expect(ids(mergeCommentPage(local, [c("b"), c("new")], "after"))).toEqual([
      "a",
      "a1",
      "a1x",
      "b",
      "new",
    ]);
  });

  it("puts earlier pages ahead and can start over", () => {
    expect(ids(mergeCommentPage([c("c")], [c("a"), c("b")], "before"))).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(ids(mergeCommentPage(thread, [c("x")], "replace"))).toEqual(["x"]);
  });
});

describe("removeComment", () => {
  it("removes a comment without replies", () => {
    expect(ids(removeComment(thread, "c", "now"))).toEqual([
      "a",
      "a1",
      "a1x",
      "b",
      "b1",
    ]);
    expect(ids(removeComment(thread, "missing", "now"))).toEqual(ids(thread));
  });

  it("keeps a comment with replies as a deleted placeholder", () => {
    const result = removeComment(thread, "a1", "now");
    expect(ids(result)).toEqual(ids(thread));
    expect(result[1]!.deletedAt).toBe("now");
  });

  it("drops deleted parents left without replies", () => {
    const withPlaceholders = removeComment(
      removeComment(thread, "a", "t1"),
      "a1",
      "t2",
    );
    expect(
      withPlaceholders.filter((item) => item.deletedAt).map((item) => item.id),
    ).toEqual(["a", "a1"]);
    expect(ids(removeComment(withPlaceholders, "a1x", "t3"))).toEqual(["b", "b1", "c"]);
  });
});

describe("commentIdFromHash", () => {
  it("reads the comment id from a URL fragment", () => {
    expect(commentIdFromHash("#cmt_123")).toBe("cmt_123");
    expect(commentIdFromHash("cmt%5Fx")).toBe("cmt_x");
    expect(commentIdFromHash("#")).toBeNull();
    expect(commentIdFromHash("")).toBeNull();
    expect(commentIdFromHash("#%E0%A4%A")).toBe("%E0%A4%A");
  });
});
