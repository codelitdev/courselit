import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name.startsWith(".")
        ? []
        : sourceFiles(path);
    }
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

/** Every `<form ...>` opening tag in a file. */
function formTags(source: string): string[] {
  return [...source.matchAll(/<form\b(?:=>|[^>])*>/g)].map((match) => match[0]);
}

describe("storefront forms", () => {
  // A form submitted before the page hydrates falls back to a native submit.
  // GET would put the learner's email in the URL, history and server logs.
  it("declare method=post so a submit before hydration never puts fields in the URL", () => {
    const offenders = ["app", "components"]
      .flatMap((dir) => sourceFiles(join(root, dir)))
      .flatMap((file) =>
        formTags(readFileSync(file, "utf8"))
          .filter((tag) => !/\bmethod="post"/.test(tag))
          .map(() => relative(root, file)),
      );
    expect(offenders).toEqual([]);
  });
});
