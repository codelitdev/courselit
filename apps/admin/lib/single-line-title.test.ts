import { describe, expect, it } from "bun:test";
import { isTitleEnter, singleLineTitle } from "./single-line-title";

describe("singleLineTitle", () => {
  it("joins pasted lines with a space", () => {
    expect(singleLineTitle("Day 1: Your first loose rose\nToday we paint")).toBe(
      "Day 1: Your first loose rose Today we paint",
    );
    expect(singleLineTitle("A \r\n\r\n B")).toBe("A B");
  });

  it("keeps a one-line title as typed", () => {
    expect(singleLineTitle("Lesson  one ")).toBe("Lesson  one ");
  });
});

describe("isTitleEnter", () => {
  it("moves on for Enter, with or without Shift", () => {
    expect(isTitleEnter({ key: "Enter" })).toBe(true);
    expect(isTitleEnter({ key: "Enter", shiftKey: true })).toBe(true);
  });

  it("ignores Enter while an input method is composing, and other keys", () => {
    expect(isTitleEnter({ key: "Enter", isComposing: true })).toBe(false);
    expect(isTitleEnter({ key: "a" })).toBe(false);
  });
});
