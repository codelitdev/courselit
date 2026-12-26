import { describe, expect, it } from "bun:test";
import { slugify } from "./slugs.js";

describe("slugify", () => {
  it("keeps the letters under accents", () => {
    expect(slugify("Über uns")).toBe("uber-uns");
    expect(slugify("Größe & Süße: äöü")).toBe("grosse-susse-aou");
    expect(slugify("Crème brûlée à São Paulo")).toBe("creme-brulee-a-sao-paulo");
    expect(slugify("Tiếng Việt, Łódź, İstanbul, Smørrebrød")).toBe(
      "tieng-viet-lodz-istanbul-smorrebrod",
    );
  });

  it("joins words at apostrophes and trims separators", () => {
    expect(slugify("  Lena’s Template Shop! ")).toBe("lenas-template-shop");
  });

  it("is empty when no Latin letter or digit is left", () => {
    expect(slugify("日本語 हिन्दी")).toBe("");
    expect(slugify("!!!")).toBe("");
  });

  it("leaves an address it made unchanged and stays within the length", () => {
    for (const slug of ["ber-uns", "gr-e-s-e", "a-1-b"])
      expect(slugify(slug)).toBe(slug);
    expect(slugify("ab cd", 3)).toBe("ab");
    expect(slugify("a".repeat(300))).toHaveLength(200);
  });
});
