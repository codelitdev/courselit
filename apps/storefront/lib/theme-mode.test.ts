import { describe, expect, it } from "bun:test";
import { THEME_MODE_KEY, THEME_MODE_SCRIPT } from "./theme-mode";

function classesAfter(getItem: (key: string) => string | null): string[] {
  const classes: string[] = [];
  new Function("localStorage", "document", THEME_MODE_SCRIPT)(
    { getItem },
    { documentElement: { classList: { add: (name: string) => classes.push(name) } } },
  );
  return classes;
}

describe("THEME_MODE_SCRIPT", () => {
  it("sets the dark class only for a saved dark choice", () => {
    const saved = (mode: string | null) => (key: string) =>
      key === THEME_MODE_KEY ? mode : null;
    expect(classesAfter(saved("dark"))).toEqual(["dark"]);
    expect(classesAfter(saved("light"))).toEqual([]);
    expect(classesAfter(saved(null))).toEqual([]);
  });

  it("does nothing when storage is blocked", () => {
    expect(
      classesAfter(() => {
        throw new Error("SecurityError");
      }),
    ).toEqual([]);
  });
});
