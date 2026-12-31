import { describe, expect, test } from "bun:test";
import { findInSource, findUntranslated } from "../scripts/untranslated.ts";

/**
 * Literals that are fine to leave in English. A file entry without `text`
 * covers the whole file. Each needs a reason a reviewer can check.
 */
const ALLOWED: Array<{ file: string; text?: string; reason: string }> = [
  {
    file: "apps/storefront/app/global-error.tsx",
    reason: "Replaces the root layout when it fails, so the school's language is unknown",
  },
  {
    file: "apps/storefront/components/communities/learner-gif-picker.tsx",
    text: "GIF",
    reason: "Decorative mark next to a translated aria-label",
  },
  {
    file: "apps/storefront/components/communities/learner-youtube-picker.tsx",
    text: "https://youtube.com/watch?v=…",
    reason: "Example link, not words",
  },
  {
    file: "packages/page-blocks/src/blocks/_shared/fields.tsx",
    reason: "Block settings fields, shown only in the admin page editor",
  },
  {
    file: "packages/page-blocks/src/blocks/banner/widget.tsx",
    text: "Product: shows the product, its plans and the buy button on its sales page.",
    reason: "Placeholder shown only while editing in the admin",
  },
  {
    file: "packages/page-blocks/src/blocks/newsletter-signup/admin-widget.tsx",
    reason: "Block settings, shown only in the admin page editor",
  },
  {
    file: "packages/page-blocks/src/blocks/home-hero/widget.tsx",
    text: "Homepage hero: shows your tagline and first offer once you add them.",
    reason: "Placeholder shown only while editing in the admin",
  },
  {
    file: "packages/page-blocks/src/blocks/home-offers/widget.tsx",
    text: "Offers: your published courses, downloads and community appear here.",
    reason: "Placeholder shown only while editing in the admin",
  },
];

const allowed = (item: { file: string; text: string }) =>
  ALLOWED.some(
    (entry) => entry.file === item.file && (entry.text === undefined || entry.text === item.text),
  );

describe("untranslated learner text", () => {
  test("storefront and page blocks write no English straight into JSX", () => {
    const found = findUntranslated()
      .filter((item) => !allowed(item))
      .map((item) => `${item.file}:${item.line}  ${JSON.stringify(item.text)}`);
    // Move the text into the message catalogues and render it with t(...),
    // or add it to ALLOWED with a reason.
    expect(found).toEqual([]);
  });

  test("the allowlist has no stale entries", () => {
    const literals = findUntranslated();
    const stale = ALLOWED.filter(
      (entry) =>
        !literals.some(
          (item) =>
            item.file === entry.file && (entry.text === undefined || entry.text === item.text),
        ),
    ).map((entry) => `${entry.file} ${entry.text ?? ""}`.trim());
    expect(stale).toEqual([]);
  });

  test("finds JSX text and read-out attributes, and skips translated values", () => {
    const found = findInSource(
      "x.tsx",
      `export const A = () => (
        <div aria-label="Close menu" className="flex gap-2">
          Sold out
          <input placeholder={"Your email"} />
          <img alt={t("logo")} />
          {"Buy now"}
          {t("free")} · 42
        </div>
      );`,
    ).map((item) => item.text);
    expect(found).toEqual(["Close menu", "Sold out", "Your email", "Buy now"]);
  });
});
