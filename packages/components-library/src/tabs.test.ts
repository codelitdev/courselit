import { describe, expect, it } from "bun:test";
import { scrollEdges } from "./tabs";

describe("scrollEdges", () => {
  it("shows no fade when every tab fits", () => {
    expect(scrollEdges({ scrollLeft: 0, scrollWidth: 600, clientWidth: 600 })).toEqual({
      start: false,
      end: false,
    });
  });

  it("fades the end when more tabs are hidden to the right", () => {
    expect(scrollEdges({ scrollLeft: 0, scrollWidth: 1000, clientWidth: 600 })).toEqual({
      start: false,
      end: true,
    });
  });

  it("fades both edges in the middle, and only the start at the end", () => {
    expect(scrollEdges({ scrollLeft: 200, scrollWidth: 1000, clientWidth: 600 })).toEqual({
      start: true,
      end: true,
    });
    expect(scrollEdges({ scrollLeft: 400, scrollWidth: 1000, clientWidth: 600 })).toEqual({
      start: true,
      end: false,
    });
  });

  it("ignores sub-pixel scroll positions", () => {
    expect(scrollEdges({ scrollLeft: 0.5, scrollWidth: 1000.4, clientWidth: 1000 })).toEqual({
      start: false,
      end: false,
    });
    expect(scrollEdges({ scrollLeft: 399.6, scrollWidth: 1000, clientWidth: 600 })).toEqual({
      start: true,
      end: false,
    });
  });
});
