import { describe, expect, test } from "bun:test";
import { courseLitBlockStarterSettings } from "./starter";

describe("courseLitBlockStarterSettings", () => {
  test("never mentions another product", () => {
    const text = JSON.stringify(courseLitBlockStarterSettings()).toLowerCase();
    for (const word of ["frontlit", "front office", "help desk", "website builder"]) {
      expect(text).not.toContain(word);
    }
  });

  test("links only to pages a school's storefront has", () => {
    const links: string[] = [];
    const collect = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(collect);
      if (value && typeof value === "object") {
        for (const [key, inner] of Object.entries(value)) {
          if (/action$/i.test(key) && typeof inner === "string") links.push(inner);
          else collect(inner);
        }
      }
    };
    collect(courseLitBlockStarterSettings());
    expect(links.length).toBeGreaterThan(0);
    expect(new Set(links)).toEqual(new Set(["/products", "/blog", "/join"]));
  });

  test("gives list items new ids on every call", () => {
    let n = 0;
    const first = courseLitBlockStarterSettings(() => `id-${n++}`);
    const second = courseLitBlockStarterSettings(() => `id-${n++}`);
    const ids = (s: typeof first) =>
      [
        ...((s.faq?.items ?? []) as { id: string }[]),
        ...((s.marquee?.items ?? []) as { id: string }[]),
      ].map((item) => item.id);
    expect(new Set([...ids(first), ...ids(second)]).size).toBe(16);
  });
});
