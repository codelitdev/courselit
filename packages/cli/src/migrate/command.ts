/**
 * `courselit migrate`: moves a v0 school into this 1.0 installation
 * (docs/cli.md, section 4). The host reads v0's MongoDB and writes a bundle;
 * the deployed API image checks and imports it, so the import always runs
 * with the code of the installed version.
 */
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { access, chmod, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { BUNDLE_VERSION } from "@courselit/migration-bundle";
import { backup as backupInstallation } from "../backup.ts";
import { tail } from "../compose.ts";
import { ConfigError, checkName } from "../config.ts";
import { DEFAULT_NAME, defaultBaseDir, loadPrevious } from "../install.ts";
import { CLI_VERSION, NPX } from "../pins.ts";
import { ClackUi, canAsk, PlainUi, type Ui } from "../ui.ts";
import { ExportError, exportSchool, mongoSource, withMongo } from "./export.ts";

/** The v0 connection string can hold a password, so it can come from here. */
export const MONGO_URI_ENV = "COURSELIT_MONGO_URI";

export interface MigrateFlags {
  noInput?: boolean;
  json?: boolean;
  dir?: string;
  name?: string;
  mongoUri?: string;
  school?: string;
  subdomain?: string;
  apply?: boolean;
  /** Only export the bundle to this file. */
  out?: string;
  /** Import this bundle instead of exporting one. */
  in?: string;
  /** Apply without asking to confirm. */
  yes?: boolean;
  noBackup?: boolean;
  /** Move the payment keys without registering webhooks with them. */
  skipPaymentWebhooks?: boolean;
}

/** What `courselit-internal import` reports (apps/api/src/migrations/school-import.ts). */
export interface ImportReport {
  mode: "dry_run" | "apply";
  status: "imported" | "checked" | "blocked";
  source: { domainId: string; name: string };
  schoolPublicId: string | null;
  blocking: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
  steps: Array<{
    name: string;
    counts: Record<string, number>;
    rejectionByCode: Record<string, number>;
    warningByCode?: Record<string, number>;
  }>;
  notImported: Record<string, number>;
  verificationChallenges: Array<{ hostname: string; name: string; value: string }>;
  /** The school read back after the import and compared with the bundle. */
  verification?: {
    passed: boolean;
    checks: Array<{ name: string; checked: number; failed: number }>;
  } | null;
}

export interface MigrateResult {
  status: "exported" | "checked" | "imported" | "blocked";
  bundle?: string;
  report?: ImportReport;
  /** Where the reports were saved. */
  reports?: { owner: string; operator: string };
  backup?: { dump: string; env: string };
}

/** Runs `courselit-internal <args>` in the installation's API image. */
export type RunImage = (
  dir: string,
  args: string[],
  stdinFile?: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface MigrateDeps {
  runImage?: RunImage;
  exportBundle?: (
    uri: string,
    file: string,
    school?: string,
  ) => Promise<{ school: { name: string }; documents: number }>;
  backup?: typeof backupInstallation;
  now?: () => Date;
}

const runImageInDocker: RunImage = (dir, args, stdinFile) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      ["compose", "run", "--rm", "-T", "api", "courselit-internal", ...args],
      { cwd: dir, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (stdinFile) {
      const input = createReadStream(stdinFile);
      input.on("error", (error) => child.stdin.destroy(error));
      input.pipe(child.stdin);
    } else child.stdin.end();
  });

const exportFromMongo: NonNullable<MigrateDeps["exportBundle"]> = (uri, file, school) =>
  withMongo(uri, async (db) => {
    const result = await exportSchool(mongoSource(db), file, { school });
    const documents = Object.values(result.collections).reduce(
      (sum, collection) => sum + collection.count,
      0,
    );
    return { school: result.school, documents };
  });

/** The one JSON object `courselit-internal` prints last on stdout. */
function imageOutput(
  run: { code: number; stdout: string; stderr: string },
  what: string,
): Record<string, unknown> {
  const line = run.stdout.trim().split("\n").filter(Boolean).at(-1);
  if (line) {
    try {
      return JSON.parse(line) as Record<string, unknown>;
    } catch {}
  }
  throw new ConfigError(
    `CourseLit's API image couldn't ${what}:\n${tail(run.stderr || run.stdout)}`,
  );
}

function fail(message: string): never {
  throw new ConfigError(message);
}

/** The flags that decide what runs, checked before anything happens. */
function checkFlags(flags: MigrateFlags, env: NodeJS.ProcessEnv) {
  const uri = flags.mongoUri?.trim() || env[MONGO_URI_ENV]?.trim() || "";
  if (flags.in && uri)
    fail("Give either --in or a MongoDB connection string, not both.");
  if (flags.in && flags.out) fail("--out exports a bundle; it doesn't go with --in.");
  if (flags.out && flags.apply)
    fail("--out only exports. Import the bundle with --in.");
  if (flags.in && flags.school)
    fail("--school picks the school to export; a bundle holds one.");
  if (flags.out && flags.subdomain)
    fail("--subdomain applies to the import, not --out.");
  return uri;
}

export async function migrate(
  flags: MigrateFlags,
  ask = !flags.noInput && canAsk(),
  ui: Ui = ask ? new ClackUi() : new PlainUi(),
  deps: MigrateDeps = {},
): Promise<MigrateResult> {
  const runImage = deps.runImage ?? runImageInDocker;
  const exportBundle = deps.exportBundle ?? exportFromMongo;
  const now = deps.now ?? (() => new Date());
  try {
    if (ask) ui.intro(`CourseLit migrate ${CLI_VERSION}`);
    let uri = checkFlags(flags, process.env);
    if (!flags.in && !uri) {
      if (!ask) {
        fail(
          `Give the 0.74 MongoDB connection string with ${MONGO_URI_ENV} (or --mongo-uri), or a bundle with --in.`,
        );
      }
      uri = (
        await ui.secret("0.74 MongoDB connection string, with the database name")
      ).trim();
      if (!uri) fail("A MongoDB connection string is needed to read the 0.74 school.");
    }

    // Export only: no installation needed.
    if (flags.out) {
      const file = path.resolve(flags.out);
      const exported = await runExport(ui, exportBundle, uri, file, flags.school);
      ui.outro(
        `Wrote ${exported.documents} documents of ${exported.school.name} to ${file}. ` +
          "It holds the school's personal data and secrets, and only your user can read it.",
      );
      return { status: "exported", bundle: file };
    }

    const name = checkName(flags.name ?? DEFAULT_NAME);
    const dir = path.join(path.resolve(flags.dir ?? defaultBaseDir()), name);
    const previous = await loadPrevious(dir);
    if (!previous.metadata) {
      fail(
        `There's no CourseLit installation at ${dir}. Install CourseLit first with \`${NPX} install\`, ` +
          "or pick it with --name or --dir.",
      );
    }

    const version = imageOutput(await runImage(dir, ["version"]), "start");
    const formats = Array.isArray(version.bundleFormats) ? version.bundleFormats : [];
    if (!formats.includes(BUNDLE_VERSION)) {
      fail(
        `The installed CourseLit (${String(version.version ?? "unknown")}) can't import 0.74 schools yet. ` +
          `Update it by running \`${NPX} install\` again, then migrate.`,
      );
    }

    const folder = path.join(dir, "migrations");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await chmod(folder, 0o700);
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    let bundle: string;
    let madeBundle = false;
    if (flags.in) {
      bundle = path.resolve(flags.in);
      await access(bundle).catch(() => fail(`There's no bundle at ${bundle}.`));
    } else {
      bundle = path.join(folder, `${stamp}.bundle`);
      await runExport(ui, exportBundle, uri, bundle, flags.school);
      madeBundle = true;
    }

    const importArgs = flags.subdomain ? [`--subdomain=${flags.subdomain.trim()}`] : [];
    const checking = ui.spinner();
    checking.start("Checking what would move (nothing is written)");
    const checked = await importInImage(
      runImage,
      dir,
      ["import", ...importArgs],
      bundle,
    );
    checking.stop(
      checked.status === "blocked"
        ? "The check found problems"
        : "Checked what would move",
    );
    let report = checked;
    let backup: MigrateResult["backup"];

    if (checked.status !== "blocked" && flags.apply) {
      ui.note(ownerReport(checked), `What would move from ${checked.source.name}`);
      if (ask && !flags.yes) {
        const go = await ui.confirm(
          "Import the school now? Stop CourseLit 0.74, or block writes to it, first: changes made there after the export don't move.",
          false,
        );
        if (!go) fail("Nothing was imported.");
      }
      if (!flags.noBackup) {
        const spin = ui.spinner();
        spin.start("Backing up the databases first");
        const saved = await (deps.backup ?? backupInstallation)(
          dir,
          previous.metadata,
          {
            now: now(),
          },
        );
        backup = saved ?? undefined;
        spin.stop(
          saved
            ? `Backed up the databases to ${saved.dump}`
            : "No databases to back up yet",
        );
      }
      const importing = ui.spinner();
      importing.start("Importing the school");
      report = await importInImage(
        runImage,
        dir,
        [
          "import",
          "--apply",
          ...importArgs,
          ...(flags.skipPaymentWebhooks ? ["--skip-payment-webhooks"] : []),
        ],
        bundle,
      );
      importing.stop(
        report.status === "imported" ? "Imported the school" : "The import stopped",
      );
    }

    const reports = await saveReports(folder, stamp, report);
    if (report.status === "blocked") {
      for (const item of report.blocking) ui.error(item.message);
      ui.fail(
        `Nothing was imported. Fix the problems above and run migrate again. Reports: ${reports.owner}`,
      );
      return { status: "blocked", bundle, report, reports, backup };
    }
    ui.note(
      ownerReport(report),
      report.status === "imported" ? "Moved" : "What would move",
    );
    if (report.status === "checked") {
      ui.outro(
        `This was a check; nothing was written. Run it again with --apply to import${flags.in ? "" : ` (or with --in ${bundle})`}. Report: ${reports.owner}`,
      );
      return { status: "checked", bundle, report, reports };
    }
    // The bundle holds the school's personal data; the import has it now.
    if (madeBundle) await rm(bundle, { force: true });
    ui.outro(
      `${report.source.name} has moved here. Point its domain at this server, and everyone signs in with an emailed code. Report: ${reports.owner}`,
    );
    return {
      status: "imported",
      ...(madeBundle ? {} : { bundle }),
      report,
      reports,
      backup,
    };
  } catch (error) {
    if (error instanceof ExportError) {
      const wrapped = new ConfigError(error.message);
      wrapped.shown = ui.fail(error.message);
      throw wrapped;
    }
    if (error instanceof ConfigError) {
      error.shown = ui.fail(error.message);
    }
    throw error;
  } finally {
    ui.close();
  }
}

async function runExport(
  ui: Ui,
  exportBundle: NonNullable<MigrateDeps["exportBundle"]>,
  uri: string,
  file: string,
  school?: string,
) {
  const spin = ui.spinner();
  spin.start("Reading the school from CourseLit 0.74 (read only)");
  try {
    const exported = await exportBundle(uri, file, school);
    spin.stop(`Read ${exported.documents} documents of ${exported.school.name}`);
    return exported;
  } catch (error) {
    spin.stop("Couldn't read the school");
    throw error;
  }
}

async function importInImage(
  runImage: RunImage,
  dir: string,
  args: string[],
  bundle: string,
): Promise<ImportReport> {
  const output = imageOutput(await runImage(dir, args, bundle), "import the bundle");
  if (output.report && typeof output.report === "object")
    return output.report as ImportReport;
  const error = String(output.error ?? "unknown");
  const [code, ...rest] = error.split(":");
  throw new ConfigError(
    code === "database_url_required"
      ? "CourseLit's API image has no database configured. Run install again."
      : `The import failed (${code}): ${rest.join(":") || error}`,
  );
}

const STEP_NAMES: Record<string, string> = {
  older_data: "Older 0.74 data brought up to date",
  school: "School",
  payments: "Payment settings",
  media: "Files",
  learners: "Learners",
  team: "Team",
  products: "Products",
  blog_posts: "Blog posts",
  payment_plans: "Payment plans",
};

/** Counts every step keeps; rejections are listed by code instead. */
const BOOKKEEPING = new Set(["seen", "ready", "rejected", "alreadyMapped"]);

/** `lessonsImported` or `lessons_imported` → `lessons imported`. */
const words = (key: string) =>
  key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`).replace(/_/g, " ");
const title = (name: string) => {
  const spaced = name.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** The report for the school's owner: what moved, what changed, what's left. */
export function ownerReport(report: ImportReport): string {
  const lines: string[] = [];
  for (const step of report.steps) {
    const counts = Object.entries(step.counts)
      .filter(([key, count]) => count > 0 && !BOOKKEEPING.has(key))
      .map(([key, count]) => `${count} ${words(key)}`);
    const rejected = Object.entries(step.rejectionByCode).map(
      ([code, count]) => `${count} ${code.replace(/_/g, " ")}`,
    );
    lines.push(
      `${STEP_NAMES[step.name] ?? title(step.name)}: ${counts.join(", ") || "nothing"}` +
        (rejected.length ? `; left out: ${rejected.join(", ")}` : ""),
    );
  }
  if (report.warnings.length > 0) {
    lines.push("", "Changed on the way:");
    for (const warning of report.warnings) lines.push(`- ${warning.message}`);
  }
  if (report.verification) {
    const { checks, passed } = report.verification;
    const compared = checks.reduce((total, check) => total + check.checked, 0);
    const failed = checks.filter((check) => check.failed > 0);
    lines.push(
      "",
      passed
        ? `Read back and compared with CourseLit 0.74: ${compared} records, no differences.`
        : `Read back and compared with CourseLit 0.74: differences in ${failed
            .map((check) => `${check.name.replace(/_/g, " ")} (${check.failed})`)
            .join(", ")}. The JSON report lists them.`,
    );
  }
  const left = Object.entries(report.notImported).filter(([, count]) => count > 0);
  if (left.length > 0) {
    lines.push(
      "",
      "In the bundle but not imported by this version:",
      ...left.map(([collection, count]) => `- ${collection}: ${count}`),
    );
  }
  // A check's challenges are made again on import, so only an import's count.
  if (report.status === "imported" && report.verificationChallenges.length > 0) {
    lines.push(
      "",
      "To keep the custom domain, add these DNS TXT records, then verify it in the admin:",
    );
    for (const challenge of report.verificationChallenges) {
      lines.push(`- ${challenge.name}  TXT  ${challenge.value}`);
    }
  }
  return lines.join("\n");
}

/** The owner report, and the full report for whoever runs the server. */
async function saveReports(folder: string, stamp: string, report: ImportReport) {
  const owner = path.join(folder, `${stamp}-report.txt`);
  const operator = path.join(folder, `${stamp}-report.json`);
  const blocking = report.blocking.map((item) => `- ${item.message}`);
  const text = [
    `${report.source.name}: ${report.status === "imported" ? "imported" : report.status === "checked" ? "checked, nothing written" : "blocked, nothing written"}`,
    ...(blocking.length ? ["", "Blocking:", ...blocking] : []),
    "",
    ownerReport(report),
    "",
  ].join("\n");
  await writeFile(owner, text, { mode: 0o600 });
  await writeFile(operator, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  return { owner, operator };
}
