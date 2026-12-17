import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_INDEPENDENT_WORKSPACES, ciScope } from "./ci-scope.mjs";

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
