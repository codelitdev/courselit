import { describe, expect, it } from "bun:test";
import { BundleError } from "@courselit/migration-bundle";
import { type InternalCliDeps, runInternalCli } from "./internal-cli.js";
import type { SchoolImportReport } from "./migrations/school-import.js";
import { API_VERSION } from "./version.js";

function report(status: SchoolImportReport["status"]): SchoolImportReport {
  return {
    mode: status === "imported" ? "apply" : "dry_run",
    status,
    source: { domainId: "d1", name: "school" },
    schoolPublicId: null,
    blocking: status === "blocked" ? [{ code: "school_exists", message: "…" }] : [],
    warnings: [],
    steps: [],
    notImported: {},
    verificationChallenges: [],
    verification: null,
  };
}

function harness(
  env: Record<string, string | undefined> = {},
  migrate?: InternalCliDeps["migrate"],
  importBundle?: InternalCliDeps["importBundle"],
) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: string[] = [];
  const deps: InternalCliDeps = {
    env,
    migrate:
      migrate ??
      (async (url) => {
        calls.push(url);
        return { applied: 3, total: 40, tables: ["schools", "user"] };
      }),
    importBundle:
      importBundle ??
      (async (url, { apply, subdomain, paymentWebhooks }) => {
        calls.push(
          `import ${url} ${apply}${subdomain ? ` ${subdomain}` : ""}${paymentWebhooks ? "" : " no-webhooks"}`,
        );
        return report(apply ? "imported" : "checked");
      }),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  const json = () => out.map((line) => JSON.parse(line));
  return { deps, out, err, calls, json };
}

describe("courselit-internal", () => {
  it("prints the image version and accepted bundle formats", async () => {
    const h = harness();
    expect(await runInternalCli(["version"], h.deps)).toBe(0);
    expect(h.json()).toEqual([{ ok: true, version: API_VERSION, bundleFormats: [1] }]);
  });

  it("applies migrations against DATABASE_URL and reports the counts", async () => {
    const h = harness({ DATABASE_URL: " postgres://db/courselit " });
    expect(await runInternalCli(["migrate"], h.deps)).toBe(0);
    expect(h.calls).toEqual(["postgres://db/courselit"]);
    expect(h.json()).toEqual([
      { ok: true, version: API_VERSION, applied: 3, total: 40, tables: 2 },
    ]);
  });

  it("refuses to migrate without DATABASE_URL", async () => {
    const h = harness();
    expect(await runInternalCli(["migrate"], h.deps)).toBe(1);
    expect(h.calls).toEqual([]);
    expect(h.json()).toEqual([{ ok: false, error: "database_url_required" }]);
  });

  it("reports a failed migration without the connection string", async () => {
    const h = harness(
      { DATABASE_URL: "postgres://user:secret@db/courselit" },
      async () => {
        throw new Error("relation_conflict");
      },
    );
    expect(await runInternalCli(["migrate"], h.deps)).toBe(1);
    expect(h.out.join("")).not.toContain("secret");
    expect(h.json()).toEqual([
      { ok: false, error: "migration_failed:relation_conflict" },
    ]);
  });

  it("rejects unknown commands and extra arguments with exit code 2", async () => {
    const unknown = harness();
    expect(await runInternalCli(["export"], unknown.deps)).toBe(2);
    expect(unknown.json()).toEqual([{ ok: false, error: "unknown_command:export" }]);
    expect(unknown.err.join("")).toContain("Usage: courselit-internal");

    const extra = harness({ DATABASE_URL: "postgres://db/x" });
    expect(await runInternalCli(["migrate", "--force"], extra.deps)).toBe(2);
    expect(await runInternalCli(["import", "--force"], extra.deps)).toBe(2);
    expect(extra.calls).toEqual([]);
  });

  it("checks a bundle without --apply, and imports it with", async () => {
    const h = harness({ DATABASE_URL: "postgres://db/x" });
    expect(await runInternalCli(["import"], h.deps)).toBe(0);
    expect(await runInternalCli(["import", "--apply"], h.deps)).toBe(0);
    expect(
      await runInternalCli(["import", "--apply", "--subdomain=academy"], h.deps),
    ).toBe(0);
    expect(
      await runInternalCli(["import", "--apply", "--skip-payment-webhooks"], h.deps),
    ).toBe(0);
    expect(h.calls).toEqual([
      "import postgres://db/x false",
      "import postgres://db/x true",
      "import postgres://db/x true academy",
      "import postgres://db/x true no-webhooks",
    ]);
    expect(h.json().map((line) => [line.ok, line.report.status])).toEqual([
      [true, "checked"],
      [true, "imported"],
      [true, "imported"],
      [true, "imported"],
    ]);
  });

  it("exits 1 with the report when the import is blocked", async () => {
    const h = harness({ DATABASE_URL: "postgres://db/x" }, undefined, async () =>
      report("blocked"),
    );
    expect(await runInternalCli(["import", "--apply"], h.deps)).toBe(1);
    expect(h.json()[0]).toMatchObject({
      ok: false,
      report: { blocking: [{ code: "school_exists" }] },
    });
  });

  it("names a bad bundle, and refuses to import without DATABASE_URL", async () => {
    const bad = harness({ DATABASE_URL: "postgres://db/x" }, undefined, async () => {
      throw new BundleError(
        "bundle_truncated",
        "The bundle was cut short: it has no end.",
      );
    });
    expect(await runInternalCli(["import"], bad.deps)).toBe(1);
    expect(bad.json()).toEqual([
      { ok: false, error: "bundle_truncated:The bundle was cut short: it has no end." },
    ]);
    const none = harness();
    expect(await runInternalCli(["import"], none.deps)).toBe(1);
    expect(none.json()).toEqual([{ ok: false, error: "database_url_required" }]);
  });

  it("shows usage for help, and exits 2 with no command", async () => {
    const help = harness();
    expect(await runInternalCli(["help"], help.deps)).toBe(0);
    expect(help.err.join("")).toContain("migrate");
    const none = harness();
    expect(await runInternalCli([], none.deps)).toBe(2);
  });
});
