import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { DOCS_BASE_URL, DOCS_LINKS, docsUrl } from "./docs-links";

describe("docsUrl", () => {
  it("joins a page path onto the docs site", () => {
    expect(docsUrl("settings/payments")).toBe(`${DOCS_BASE_URL}/settings/payments`);
    expect(docsUrl("/settings/permissions/")).toBe(
      `${DOCS_BASE_URL}/settings/permissions`,
    );
    expect(docsUrl()).toBe(DOCS_BASE_URL);
  });

  const docs = join(import.meta.dir, "../../../frontlit/docs");
  const pageExists = (page: string) =>
    existsSync(join(docs, `${page}.md`)) || existsSync(join(docs, page, "index.md"));

  it("links every screen only to pages that exist in frontlit/docs", () => {
    const missing = Object.entries(DOCS_LINKS).flatMap(([area, links]) =>
      links
        .filter((link) => !pageExists(link.path))
        .map((link) => `${area}: ${link.path}`),
    );
    expect(missing).toEqual([]);
  });

  it("gives every screen at least one link, none of them twice", () => {
    for (const links of Object.values(DOCS_LINKS)) {
      expect(links.length).toBeGreaterThan(0);
      expect(new Set(links.map((link) => link.path)).size).toBe(links.length);
      expect(new Set(links.map((link) => link.text)).size).toBe(links.length);
    }
  });

  it("links inline help only to pages that exist in frontlit/docs", () => {
    const root = join(import.meta.dir, "..");
    const pages = ["app", "components"].flatMap((folder) =>
      [...new Glob("**/*.tsx").scanSync(join(root, folder))].flatMap((file) =>
        [
          ...readFileSync(join(root, folder, file), "utf8").matchAll(
            /docsUrl\("([^"]+)"\)/g,
          ),
        ].map((match) => match[1]!),
      ),
    );
    expect(pages).toContain("settings/payments");
    expect(pages.filter((page) => !pageExists(page))).toEqual([]);
  });
});
