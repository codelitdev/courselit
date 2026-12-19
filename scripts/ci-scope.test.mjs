import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_INDEPENDENT_WORKSPACES, changedLines, ciScope } from "./ci-scope.mjs";

const root = join(import.meta.dir, "..");
const read = (file) => readFileSync(join(root, file), "utf8");

describe("ciScope", () => {
  it("runs only the fast tests for documentation and website content", () => {
    expect(ciScope(["frontlit/docs/index.md", "docs/cli.md", "README.md"])).toBe(
      "docs",
    );
  });

  it("skips the API suite when the API can't be affected", () => {
    expect(ciScope(["apps/admin/app/page.tsx", "frontlit/docs/index.md"])).toBe(
      "no-api",
    );
    expect(ciScope(["apps/storefront/proxy.ts", "packages/page-blocks/src/a.ts"])).toBe(
      "no-api",
    );
  });

  it("runs everything for the API, shared packages, tooling and unknown paths", () => {
    for (const file of [
      "apps/api/src/main.ts",
      "packages/api-contract/src/index.ts",
      "packages/learner-i18n/src/index.ts",
      "packages/brand-new/src/index.ts",
      "bun.lock",
      "package.json",
      ".github/workflows/code-quality.yml",
    ]) {
      expect(ciScope(["apps/admin/app/page.tsx", file])).toBe("full");
    }
    expect(ciScope([])).toBe("full");
  });
});

// A `git diff -U0` of one file, changing each `[before, after]` line pair.
const diff = (file, ...pairs) =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    ...pairs.flatMap(([before, after], i) => [
      `@@ -${i + 2} +${i + 2} @@`,
      `-${before}`,
      `+${after}`,
    ]),
  ].join("\n");
const bump = (file, indent = "  ") =>
  diff(file, [
    `${indent}"version": "0.80.0-alpha.0",`,
    `${indent}"version": "0.80.0-alpha.1",`,
  ]);
const diffsOf = (diffs) => (file) => diffs[file] ?? "";

describe("release scope", () => {
  // The files #1239 changed.
  const releaseDiffs = {
    "package.json": bump("package.json"),
    "apps/api/package.json": bump("apps/api/package.json"),
    "apps/admin/package.json": bump("apps/admin/package.json"),
    "apps/storefront/package.json": bump("apps/storefront/package.json"),
    "packages/cli/package.json": bump("packages/cli/package.json"),
    "bun.lock": [bump("bun.lock", "      "), bump("bun.lock", "      ")].join("\n"),
    ".release-please-manifest.json": diff(".release-please-manifest.json", [
      '  ".": "0.80.0-alpha.0"',
      '  ".": "0.80.0-alpha.1"',
    ]),
    "docs/cli.md": diff("docs/cli.md", ["0.80.0-alpha.0", "0.80.0-alpha.1"]),
    "frontlit/docs/self-hosting/deploy.md": "",
  };

  it("runs only the fast tests for a version bump", () => {
    expect(ciScope(Object.keys(releaseDiffs), diffsOf(releaseDiffs))).toBe("release");
    expect(ciScope(["package.json"], diffsOf(releaseDiffs))).toBe("release");
  });

  it("runs everything when a version file changes more than its version", () => {
    const dependency = diff("apps/api/package.json", [
      '    "zod": "^3.23.0",',
      '    "zod": "^4.0.0",',
    ]);
    const lockEntry = diff("bun.lock", [
      '    "zod": ["zod@3.23.8", "", {}, "sha512-a"],',
      '    "zod": ["zod@4.0.0", "", {}, "sha512-b"],',
    ]);
    for (const [file, extra] of [
      ["apps/api/package.json", dependency],
      ["bun.lock", lockEntry],
    ]) {
      const diffs = {
        ...releaseDiffs,
        [file]: `${releaseDiffs[file]}\n${extra}`,
      };
      expect(ciScope(Object.keys(diffs), diffsOf(diffs))).toBe("full");
    }
  });

  it("runs everything when a bump comes with code or another file", () => {
    for (const file of [
      "apps/api/src/version.ts",
      "tsconfig.json",
      "packages/cli/bin/a.json",
    ]) {
      const diffs = { ...releaseDiffs, [file]: bump(file) };
      expect(ciScope(Object.keys(diffs), diffsOf(diffs))).toBe("full");
    }
  });

  it("runs everything for a version file whose diff has no lines, such as a mode change", () => {
    expect(ciScope(["package.json"], () => "")).toBe("full");
  });

  it("reads only the changed lines of a diff", () => {
    expect(changedLines(bump("package.json"))).toEqual([
      '  "version": "0.80.0-alpha.0",',
      '  "version": "0.80.0-alpha.1",',
    ]);
  });
});

describe("what the API depends on", () => {
  it("doesn't include a workspace the API suite is skipped for", () => {
    const manifests = new Map(
      ["apps", "packages"]
        .flatMap((parent) =>
          readdirSync(join(root, parent)).map((name) => `${parent}/${name}`),
        )
        .flatMap((dir) => {
          try {
            return [[dir, JSON.parse(read(`${dir}/package.json`))]];
          } catch {
            return []; // Leftover folder without a package.
          }
        }),
    );
    const dirOf = new Map([...manifests].map(([dir, { name }]) => [name, dir]));
    const reached = new Set(["apps/api"]);
    for (const dir of reached) {
      const { dependencies, devDependencies } = manifests.get(dir);
      for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
        if (dirOf.has(name)) reached.add(dirOf.get(name));
      }
    }
    expect(reached.size).toBeGreaterThan(1);
    expect(API_INDEPENDENT_WORKSPACES.filter((dir) => reached.has(dir))).toEqual([]);
  });

  it("runs every API test that reads another app's files in a no-api run", () => {
    const workflow = read(".github/workflows/code-quality.yml");
    const readers = readdirSync(join(root, "apps/api/src"), { recursive: true })
      .filter((file) => file.endsWith(".test.ts"))
      .filter((file) =>
        /import\.meta\.(dir|url)[^;]*?["'`]\.\.\/\.\.\/|["'`]\.\.\/\.\.\/[^;]*?import\.meta\.(dir|url)/.test(
          read(`apps/api/src/${file}`),
        ),
      );
    expect(readers).toContain("ui-surface.test.ts");
    expect(readers).toContain("commerce-receipts.test.ts");
    for (const file of readers) expect(workflow).toContain(`src/${file}`);
  });
});
