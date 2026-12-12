import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

describe("block forms", () => {
  // A form submitted before the page hydrates falls back to a native submit.
  // GET would put the visitor's email in the URL, history and server logs.
  it("declare method=post so a submit before hydration never puts fields in the URL", () => {
    const offenders = sourceFiles(import.meta.dir).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/<form\b(?:=>|[^>])*>/g)]
        .filter((match) => !/\bmethod="post"/.test(match[0]))
        .map(() => relative(import.meta.dir, file)),
    );
    expect(offenders).toEqual([]);
  });
});
