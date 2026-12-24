import { describe, expect, it } from "bun:test";
import { COURSELIT_SYSTEM_THEMES } from "@courselit/page-blocks/theme";
import { generateThemeStyles } from "@frontlit/page-builder/renderer";
import { resolveSchoolTheme, schoolThemeStyleTag } from "./site-theme";

describe("school theme", () => {
  it("renders every theme exactly as the theme renderer writes it", () => {
    for (const theme of COURSELIT_SYSTEM_THEMES) {
      const custom = resolveSchoolTheme(theme.id, theme.theme as never);
      expect(custom.theme).toEqual(theme.theme);
      expect(schoolThemeStyleTag(custom)).toBe(generateThemeStyles(theme, ":root"));
    }
  });

  it("keeps custom colors, shadows and class names", () => {
    const theme = resolveSchoolTheme(null, {
      colors: { light: { primary: "oklch(0.7 0.1 20)", shadowSm: "0 1px 2px #000;" } },
      interactives: { link: { custom: "[&>span]:underline" } },
    });
    const css = schoolThemeStyleTag(theme);
    expect(css).toContain("--primary: oklch(0.7 0.1 20);");
    expect(css).toContain("--shadow-sm: 0 1px 2px #000;");
    expect(theme.theme.interactives.link?.custom).toBe("[&>span]:underline");
  });

  it("uses the base theme's value for one that isn't a single CSS value", () => {
    const base = schoolThemeStyleTag(resolveSchoolTheme(null, {}));
    for (const value of ["</style><b>", "none} body {display:none", ["</style>"], {}]) {
      const css = schoolThemeStyleTag(
        resolveSchoolTheme(null, {
          colors: { light: { shadowSm: value, primary: value } },
        }),
      );
      expect(css).toBe(base);
    }
    const theme = structuredClone(resolveSchoolTheme(null, null));
    theme.theme.colors.light.shadowSm = "</style>";
    expect(schoolThemeStyleTag(theme)).not.toContain("<");
  });
});
