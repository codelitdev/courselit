"use client";

import { isThemeCssValue } from "@courselit/api-contract/website-theme";
import { COURSELIT_SYSTEM_THEMES } from "@courselit/page-blocks/theme";
import { getDefaultTheme } from "@frontlit/page-builder";
import type { Theme, ThemeStyle } from "@frontlit/page-builder/models";
import { generateThemeStyles } from "@frontlit/page-builder/renderer";

/**
 * Resolves the school's active theme.
 * Defaults to the page-builder's default theme if no themeId is provided.
 */
export function resolveSchoolTheme(
  themeId: string | null,
  themeStyle: Record<string, unknown> | null,
): Theme {
  const defaultTheme =
    COURSELIT_SYSTEM_THEMES.find((theme) => theme.id === "classic") ??
    getDefaultTheme();
  const baseTheme =
    COURSELIT_SYSTEM_THEMES.find((theme) => theme.id === themeId) ?? defaultTheme;
  if (themeStyle) {
    const theme = mergeThemeStyle(baseTheme.theme, themeStyle);
    return {
      id: baseTheme.id,
      name: baseTheme.name,
      theme: { ...theme, colors: cssColors(theme.colors, baseTheme.theme.colors) },
    };
  }

  return baseTheme;
}

function mergeThemeStyle(
  base: ThemeStyle,
  override: Record<string, unknown>,
): ThemeStyle {
  const merge = (baseValue: unknown, overrideValue: unknown): unknown => {
    if (
      baseValue &&
      overrideValue &&
      typeof baseValue === "object" &&
      typeof overrideValue === "object" &&
      !Array.isArray(baseValue) &&
      !Array.isArray(overrideValue)
    ) {
      const result: Record<string, unknown> = {
        ...(baseValue as Record<string, unknown>),
      };
      for (const [key, value] of Object.entries(overrideValue)) {
        result[key] = merge(result[key], value);
      }
      return result;
    }
    return overrideValue === undefined || overrideValue === null
      ? baseValue
      : overrideValue;
  };

  return merge(base, override) as ThemeStyle;
}

/** The theme's colors and shadows, with the base theme's own where a value
 * can't be written in a style sheet. */
function cssColors(
  colors: ThemeStyle["colors"],
  base: ThemeStyle["colors"],
): ThemeStyle["colors"] {
  const mode = (name: "light" | "dark") => {
    const values: Record<string, unknown> = { ...colors?.[name] };
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "number") values[key] = String(value);
      else if (!isThemeCssValue(value)) {
        values[key] = (base[name] as unknown as Record<string, unknown>)[key];
      }
    }
    return values as unknown as ThemeStyle["colors"]["light"];
  };
  return { ...colors, light: mode("light"), dark: mode("dark") };
}

export function schoolThemeStyleTag(theme: Theme, selector = ":root"): string {
  // `<` never appears in valid theme CSS; escaped, it can't end the tag.
  return generateThemeStyles(theme, selector).replaceAll("<", "\\3c ");
}
