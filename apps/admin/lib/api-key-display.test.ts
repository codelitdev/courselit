import { describe, expect, it } from "bun:test";
import { shortApiKeyPrefix } from "./api-key-display";

describe("shortApiKeyPrefix", () => {
  it("shortens a long prefix to its start and end", () => {
    const prefix = `cl_test_key_${"a".repeat(16)}${"b".repeat(16)}`;
    expect(shortApiKeyPrefix(prefix)).toBe(`cl_test_key_aaaa…${"b".repeat(8)}`);
  });

  it("keeps a short prefix whole", () => {
    expect(shortApiKeyPrefix("cl_test_key_aaaa")).toBe("cl_test_key_aaaa");
    expect(shortApiKeyPrefix("x".repeat(25))).toBe("x".repeat(25));
  });
});
