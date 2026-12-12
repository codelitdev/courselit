import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DOCS_BASE_URL, docsUrl } from "./docs-links";

describe("docsUrl", () => {
  it("joins a page path onto the docs site", () => {
    expect(docsUrl("settings/payments")).toBe(`${DOCS_BASE_URL}/settings/payments`);
    expect(docsUrl("/settings/permissions/")).toBe(`${DOCS_BASE_URL}/settings/permissions`);
    expect(docsUrl()).toBe(DOCS_BASE_URL);
  });

  it("links only to pages that exist in frontlit/docs", () => {
    const docs = join(import.meta.dir, "../../../frontlit/docs");
    for (const page of [
      "settings/payments",
      "settings/permissions",
      "products/create-a-product",
      "products/digital-downloads",
      "products/sections-and-lessons",
      "products/manage-a-product",
    ]) {
      expect(existsSync(join(docs, `${page}.md`))).toBe(true);
    }
  });
});
