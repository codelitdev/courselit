import { describe, expect, it } from "bun:test";
import { commentRoots, commentThreadPage } from "./community-comment-threads.js";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const rows = [
  { id: "a", parentCommentId: null, createdAt: at(1) },
  { id: "b", parentCommentId: null, createdAt: at(2) },
  { id: "c", parentCommentId: null, createdAt: at(3) },
  { id: "a1", parentCommentId: "a", createdAt: at(4) },
  { id: "a1x", parentCommentId: "a1", createdAt: at(6) },
  { id: "b1", parentCommentId: "b", createdAt: at(5) },
];

describe("comment threads", () => {
  it("finds each comment's top-level comment, through replies to replies", () => {
    const roots = commentRoots(rows);
    expect(roots.get("a1x")).toBe("a");
    expect(roots.get("b1")).toBe("b");
    expect(roots.get("c")).toBe("c");
    // A reply whose parent isn't in the list starts its own thread.
    expect(
      commentRoots([{ id: "z", parentCommentId: "gone", createdAt: at(1) }]).get("z"),
    ).toBe("z");
  });

  it("reads a very deep chain of replies once per comment", () => {
    const chain = Array.from({ length: 20_000 }, (_, index) => ({
      id: `r${index}`,
      parentCommentId: index === 0 ? null : `r${index - 1}`,
      createdAt: at(index),
    }));
    // Newest first, so every walk could go all the way up.
    const started = performance.now();
    const roots = commentRoots([...chain].reverse());
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(new Set(roots.values())).toEqual(new Set(["r0"]));
    expect(roots.size).toBe(chain.length);
  });

  it("does not hang on comments that reply to each other", () => {
    const loop = [
      { id: "x", parentCommentId: "y", createdAt: at(1) },
      { id: "y", parentCommentId: "x", createdAt: at(2) },
    ];
    expect(commentRoots(loop).size).toBe(2);
  });

  it("pages whole threads in order, forwards, backwards and from an anchor", () => {
    const first = commentThreadPage(rows, { limit: 2 });
    expect(first.ids).toEqual(["a", "a1", "a1x", "b", "b1"]);
    expect(first.previous).toBeNull();
    expect(first.next).toEqual({ date: at(2), id: "b" });

    const second = commentThreadPage(rows, { limit: 2, after: first.next });
    expect(second.ids).toEqual(["c"]);
    expect(second.next).toBeNull();
    expect(second.previous).toEqual({ date: at(3), id: "c" });

    const back = commentThreadPage(rows, { limit: 1, before: second.previous });
    expect(back.ids).toEqual(["b", "b1"]);
    expect(back.previous).toEqual({ date: at(2), id: "b" });
    expect(back.next).toEqual({ date: at(2), id: "b" });

    const anchored = commentThreadPage(rows, { limit: 1, anchorId: "b1" });
    expect(anchored.ids).toEqual(["b", "b1"]);
    expect(anchored.previous).not.toBeNull();

    expect(commentThreadPage(rows, { limit: 2, anchorId: "nope" }).ids).toEqual(
      first.ids,
    );
    expect(commentThreadPage([], { limit: 5 })).toEqual({
      ids: [],
      next: null,
      previous: null,
    });
  });
});
