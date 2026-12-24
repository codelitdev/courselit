import { describe, expect, it } from "bun:test";
import { createSchoolWebsiteThemeBodySchema } from "./index.js";
import { hasValidThemeColors, isThemeCssValue } from "./website-theme.js";

describe("website theme values", () => {
  it("accepts colors and shadows in every CSS form", () => {
    for (const value of [
      "#112233",
      "oklch(0.3 0.02 60 / 0.04)",
      "0 1px 2px rgba(0, 0, 0, 0.1), inset 0 0 0 1px #fff",
      "0 1px 2px #000;",
      "none",
      "",
      undefined,
    ]) {
      expect(isThemeCssValue(value)).toBe(true);
    }
  });

  it("refuses values that hold more than one CSS value", () => {
    for (const value of [
      "</style>",
      "none} body {",
      "none; color: red",
      ["#fff"],
      {},
    ]) {
      expect(isThemeCssValue(value)).toBe(false);
    }
  });

  it("checks both color modes and leaves class names alone", () => {
    const typography = { link: { custom: "[&>span]:underline" } };
    expect(hasValidThemeColors({ typography })).toBe(true);
    expect(
      hasValidThemeColors({ colors: { light: { primary: "#fff" } }, typography }),
    ).toBe(true);
    expect(hasValidThemeColors({ colors: { dark: { shadowSm: "<b>" } } })).toBe(false);
    const body = { name: "Mine", style: { colors: { light: { shadowSm: "a}b" } } } };
    expect(createSchoolWebsiteThemeBodySchema.safeParse(body).success).toBe(false);
  });
});
