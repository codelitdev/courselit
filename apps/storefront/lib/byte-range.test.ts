import { describe, expect, it } from "bun:test";
import { parseByteRange } from "./byte-range";

describe("parseByteRange", () => {
  it("reads a single range, cut to the file", () => {
    expect(parseByteRange("bytes=0-1", 10)).toEqual({ start: 0, end: 1 });
    expect(parseByteRange("bytes=4-", 10)).toEqual({ start: 4, end: 9 });
    expect(parseByteRange("bytes=4-99", 10)).toEqual({ start: 4, end: 9 });
    expect(parseByteRange("bytes=-4", 10)).toEqual({ start: 6, end: 9 });
    expect(parseByteRange("bytes=-99", 10)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("Bytes=9-9", 10)).toEqual({ start: 9, end: 9 });
  });

  it("refuses a range outside the file", () => {
    for (const [header, size] of [
      ["bytes=10-", 10],
      ["bytes=10-20", 10],
      ["bytes=-0", 10],
      ["bytes=0-", 0],
    ] as const) {
      expect(parseByteRange(header, size)).toBe("unsatisfiable");
    }
  });

  it("ignores what it doesn't serve", () => {
    for (const header of [null, "", "bytes=", "bytes=-", "bytes=5-2", "items=0-1", "bytes=0-1,4-5", "bytes=a-b"]) {
      expect(parseByteRange(header, 10)).toBeNull();
    }
  });
});
