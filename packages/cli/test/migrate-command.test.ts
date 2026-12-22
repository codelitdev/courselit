import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMigrateFlags } from "../src/cli.ts";
import { ConfigError } from "../src/config.ts";
import {
  type ImportReport,
  type MigrateDeps,
  type MigrateFlags,
  migrate,
  ownerReport,
  type RunImage,
} from "../src/migrate/command.ts";
import { PlainUi } from "../src/ui.ts";

const NOW = new Date("2026-12-20T10:00:00.000Z");

function report(overrides: Partial<ImportReport> = {}): ImportReport {
  return {
    mode: "dry_run",
    status: "checked",
    source: { domainId: "d1", name: "example-school" },
    schoolPublicId: null,
    blocking: [],
    warnings: [],
    steps: [
      {
        name: "school",
        counts: { imported: 1, alreadyMapped: 0 },
        rejectionByCode: {},
      },
      {
        name: "products",
        counts: { imported: 2, lessonsImported: 14 },
        rejectionByCode: { invalid_slug: 1 },
      },
    ],
    notImported: { certificates: 3, ongoingsequences: 0 },
    verificationChallenges: [
      {
        hostname: "learn.example.org",
        name: "_courselit.learn.example.org",
        value: "tok",
      },
    ],
    ...overrides,
  };
}

let base: string;
let dir: string;
let lines: string[];
let calls: Array<{ args: string[]; stdin?: string }>;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "courselit-migrate-"));
  dir = join(base, "courselit");
  await mkdir(dir);
  await writeFile(
    join(dir, "courselit.json"),
    JSON.stringify({ name: "courselit", cli: "0.80.0" }),
  );
  lines = [];
  calls = [];
  delete process.env.COURSELIT_MONGO_URI;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** An API image that reports `checked`, then `apply` with `--apply`. */
function image(
  options: {
    formats?: number[];
    check?: ImportReport;
    apply?: ImportReport;
    raw?: string;
  } = {},
): RunImage {
  return async (_dir, args, stdinFile) => {
    calls.push({ args, stdin: stdinFile });
    if (options.raw !== undefined)
      return { code: 1, stdout: options.raw, stderr: "boom" };
    if (args[0] === "version") {
      return {
        code: 0,
        stdout: `${JSON.stringify({ ok: true, version: "0.80.0", bundleFormats: options.formats ?? [1] })}\n`,
        stderr: "",
      };
    }
    const result = args.includes("--apply")
      ? (options.apply ??
        report({ mode: "apply", status: "imported", schoolPublicId: "sch_1" }))
      : (options.check ?? report());
    return {
      code: result.status === "blocked" ? 1 : 0,
      stdout: `noise\n${JSON.stringify({ ok: result.status !== "blocked", report: result })}\n`,
      stderr: "",
    };
  };
}

const exported: MigrateDeps["exportBundle"] = async (_uri, file) => {
  await writeFile(file, "bundle", { mode: 0o600 });
  return { school: { name: "example-school" }, documents: 42 };
};

function run(flags: MigrateFlags, deps: MigrateDeps = {}) {
  return migrate(
    { dir: base, mongoUri: "mongodb://127.0.0.1/v0", ...flags },
    false,
    new PlainUi((line) => lines.push(line)),
    {
      runImage: image(),
      exportBundle: exported,
      now: () => NOW,
      backup: async () => null,
      ...deps,
    },
  );
}

describe("migrate", () => {
  it("checks without writing, and keeps the bundle for --apply", async () => {
    const result = await run({});
    expect(result.status).toBe("checked");
    expect(calls.map((call) => call.args)).toEqual([["version"], ["import"]]);
    const folder = join(dir, "migrations");
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect(calls[1]?.stdin).toBe(result.bundle);
    expect(await readFile(result.bundle ?? "", "utf8")).toBe("bundle");
    const files = await readdir(folder);
    expect(files.sort()).toEqual([
      "2026-12-20T10-00-00-000Z-report.json",
      "2026-12-20T10-00-00-000Z-report.txt",
      "2026-12-20T10-00-00-000Z.bundle",
    ]);
    expect((await stat(join(folder, files[0] ?? ""))).mode & 0o777).toBe(0o600);
    expect(lines.join("\n")).toContain("--apply");
  });

  it("imports with --apply after a backup, then deletes the bundle it made", async () => {
    let backedUp = false;
    const result = await run(
      { apply: true, subdomain: "academy" },
      {
        backup: async () => {
          backedUp = true;
          return { dump: "/b/dump.sql.gz", env: "/b/.env" };
        },
      },
    );
    expect(result.status).toBe("imported");
    expect(backedUp).toBe(true);
    expect(result.backup?.dump).toBe("/b/dump.sql.gz");
    expect(calls.map((call) => call.args)).toEqual([
      ["version"],
      ["import", "--subdomain=academy"],
      ["import", "--apply", "--subdomain=academy"],
    ]);
    const files = await readdir(join(dir, "migrations"));
    expect(files.some((file) => file.endsWith(".bundle"))).toBe(false);
    const text = await readFile(result.reports?.owner ?? "", "utf8");
    expect(text).toContain("example-school: imported");
    expect(text).toContain("_courselit.learn.example.org  TXT  tok");
  });

  it("doesn't apply or back up when the check is blocked", async () => {
    let backedUp = false;
    const blocked = report({
      status: "blocked",
      blocking: [
        {
          code: "host_taken",
          message: "Give the school another one with --subdomain.",
        },
      ],
    });
    const result = await run(
      { apply: true },
      {
        runImage: image({ check: blocked }),
        backup: async () => {
          backedUp = true;
          return null;
        },
      },
    );
    expect(result.status).toBe("blocked");
    expect(backedUp).toBe(false);
    expect(calls.map((call) => call.args[0])).toEqual(["version", "import"]);
    expect(lines.join("\n")).toContain(
      "✗ Give the school another one with --subdomain.",
    );
  });

  it("passes --skip-payment-webhooks to the apply only", async () => {
    await run({ apply: true, skipPaymentWebhooks: true });
    expect(calls.map((call) => call.args)).toEqual([
      ["version"],
      ["import"],
      ["import", "--apply", "--skip-payment-webhooks"],
    ]);
  });

  it("skips the backup with --no-backup", async () => {
    let backedUp = false;
    await run(
      { apply: true, noBackup: true },
      {
        backup: async () => {
          backedUp = true;
          return null;
        },
      },
    );
    expect(backedUp).toBe(false);
  });

  it("imports a bundle given with --in and keeps it", async () => {
    const bundle = join(base, "school.bundle");
    await writeFile(bundle, "bundle");
    const result = await run({ mongoUri: undefined, in: bundle, apply: true });
    expect(result.status).toBe("imported");
    expect(calls[1]?.stdin).toBe(bundle);
    expect(await readFile(bundle, "utf8")).toBe("bundle");
  });

  it("only exports with --out, without an installation", async () => {
    await rm(join(dir, "courselit.json"));
    const out = join(base, "out.bundle");
    const result = await run({ out });
    expect(result).toEqual({ status: "exported", bundle: out });
    expect(calls).toEqual([]);
  });

  it("reads the connection string from COURSELIT_MONGO_URI", async () => {
    process.env.COURSELIT_MONGO_URI = "mongodb://127.0.0.1/from-env";
    let used = "";
    await run(
      { mongoUri: undefined },
      {
        exportBundle: async (uri, file, school) => {
          used = uri;
          return exported(uri, file, school);
        },
      },
    );
    expect(used).toBe("mongodb://127.0.0.1/from-env");
  });

  it("fails clearly", async () => {
    const fails = async (flags: MigrateFlags, deps: MigrateDeps, message: string) => {
      calls = [];
      const error = await run(flags, deps).catch((caught) => caught);
      expect(error).toBeInstanceOf(ConfigError);
      expect(error.message).toContain(message);
    };
    await fails({ mongoUri: undefined }, {}, "COURSELIT_MONGO_URI");
    await fails({ in: "x.bundle" }, {}, "not both");
    await fails({ out: "x.bundle", apply: true }, {}, "--out only exports");
    await fails({ name: "other" }, {}, "There's no CourseLit installation");
    await fails(
      {},
      { runImage: image({ formats: [] }) },
      "can't import 0.74 schools yet",
    );
    await fails({}, { runImage: image({ raw: "" }) }, "couldn't start");
    await fails(
      { mongoUri: undefined, in: join(base, "missing.bundle") },
      {},
      "There's no bundle",
    );
  });
});

describe("ownerReport", () => {
  it("lists what moved, what didn't, and what's left", () => {
    const text = ownerReport(
      report({
        warnings: [{ code: "communities_merged", message: "Communities became one." }],
      }),
    );
    expect(text).toContain("School: 1 imported\n");
    expect(text).toContain(
      "Products: 2 imported, 14 lessons imported; left out: 1 invalid slug",
    );
    expect(text).toContain("- Communities became one.");
    expect(text).toContain("- certificates: 3");
    expect(text).not.toContain("ongoingsequences");
    // A check's DNS challenges change on import.
    expect(text).not.toContain("TXT");
  });

  it("says whether the school read back matched", () => {
    const checks = [
      { name: "learners", checked: 9, failed: 0 },
      { name: "quiz_attempts", checked: 3, failed: 1 },
    ];
    expect(ownerReport(report({ verification: { passed: true, checks: checks.slice(0, 1) } }))).toContain(
      "Read back and compared with CourseLit 0.74: 9 records, no differences.",
    );
    expect(ownerReport(report({ verification: { passed: false, checks } }))).toContain(
      "differences in quiz attempts (1). The JSON report lists them.",
    );
  });

  it("lists what was brought up from before 0.74's data migrations", () => {
    const older = {
      name: "older_data",
      counts: { memberships_from_purchases: 2, lessons_published: 4 },
      rejectionByCode: {},
    };
    expect(ownerReport(report({ steps: [older] }))).toContain(
      "Older 0.74 data brought up to date: 2 memberships from purchases, 4 lessons published",
    );
  });
});

describe("parseMigrateFlags", () => {
  it("reads every flag", () => {
    expect(
      parseMigrateFlags([
        "--school",
        "a",
        "--subdomain",
        "b",
        "--apply",
        "--yes",
        "--no-backup",
        "--in",
        "x",
      ]),
    ).toEqual({
      school: "a",
      subdomain: "b",
      apply: true,
      yes: true,
      noBackup: true,
      in: "x",
    });
  });
});
