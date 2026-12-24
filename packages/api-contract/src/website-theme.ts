/**
 * Whether a theme's color or shadow can be written in a style sheet as one
 * value. Which colors are drawn is up to the theme renderer; this only keeps
 * out what would end the value or the rule it is in.
 */
export function isThemeCssValue(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "number") return true;
  return typeof value === "string" && !/[<>{}]|;\s*\S/.test(value);
}

/** Whether every light and dark color and shadow of a theme style is valid. */
export function hasValidThemeColors(style: Record<string, unknown>): boolean {
  const colors = style.colors;
  if (colors === undefined || colors === null) return true;
  if (typeof colors !== "object" || Array.isArray(colors)) return false;
  return ["light", "dark"].every((mode) => {
    const values = (colors as Record<string, unknown>)[mode];
    if (values === undefined || values === null) return true;
    return (
      typeof values === "object" &&
      !Array.isArray(values) &&
      Object.values(values).every(isThemeCssValue)
    );
  });
}
