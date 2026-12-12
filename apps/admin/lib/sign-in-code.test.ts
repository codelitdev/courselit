import { describe, expect, test } from "bun:test";
import { normalizeSignInCode } from "./sign-in-code";

describe("normalizeSignInCode", () => {
  test("drops spaces and other separators", () => {
    expect(normalizeSignInCode("513 354")).toBe("513354");
    expect(normalizeSignInCode(" 513-354 ")).toBe("513354");
    expect(normalizeSignInCode("513 354\n")).toBe("513354");
  });

  test("keeps a plain code unchanged", () => {
    expect(normalizeSignInCode("513354")).toBe("513354");
  });

  test("returns an empty string when there are no digits", () => {
    expect(normalizeSignInCode("  ")).toBe("");
  });
});
