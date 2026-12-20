/**
 * `courselit-internal`: the commands the self-hosting CLI (`npx courselit`)
 * runs inside the deployed API image, with
 * `docker compose run --rm api courselit-internal <command>`. Database work
 * happens here, not in the CLI, so it always runs with the code of the
 * deployed version (docs/cli.md, "Where the code runs").
 *
 * Every command prints one JSON object on stdout. Failures print
 * `{"ok":false,"error":"..."}` and exit non-zero.
 */
import { BUNDLE_VERSION, BundleError } from "@courselit/migration-bundle";
import { type MigrationResult, runMigrations } from "./db/run-migrations.js";
import type { SchoolImportReport } from "./migrations/school-import.js";
import { API_VERSION } from "./version.js";

/** v0 bundle formats `import` accepts. */
export const BUNDLE_FORMATS: readonly number[] = [BUNDLE_VERSION];

export const USAGE = `Usage: courselit-internal <command>

Commands:
  migrate   Apply the database schema migrations (needs DATABASE_URL)
  import    Check a v0 school's migration bundle, read from stdin, against
            this installation and report what would move (needs DATABASE_URL)
  import --apply
            Import it. Nothing is written unless all of it can be
  import --subdomain=<name>
            Give the school this subdomain instead of its v0 name
  import --apply --skip-payment-webhooks
            Move the payment keys without registering webhooks with them
  version   Print this image's version and the bundle formats it accepts
  help      Show this help
`;

export type InternalCliDeps = {
  env: Record<string, string | undefined>;
  migrate: (databaseUrl: string) => Promise<MigrationResult>;
  /** Reads the bundle from stdin and imports it, or only checks it. */
  importBundle: (
    databaseUrl: string,
    options: { apply: boolean; subdomain: string | null; paymentWebhooks: boolean },
  ) => Promise<SchoolImportReport>;
  out: (line: string) => void;
  err: (line: string) => void;
};

export async function runInternalCli(
  argv: readonly string[],
  deps: InternalCliDeps,
): Promise<number> {
  const print = (value: unknown) => deps.out(`${JSON.stringify(value)}\n`);
  const fail = (error: string, code = 1) => {
    print({ ok: false, error });
    return code;
  };
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    deps.err(USAGE);
    return command ? 0 : 2;
  }
  const allowed = (arg: string) =>
    command === "import" &&
    (arg === "--apply" ||
      arg === "--skip-payment-webhooks" ||
      /^--subdomain=\S+$/.test(arg));
  const unexpected = rest.filter((arg) => !allowed(arg));
  if (unexpected.length > 0)
    return fail(`unexpected_arguments:${unexpected.join(" ")}`, 2);
  switch (command) {
    case "version":
      print({ ok: true, version: API_VERSION, bundleFormats: BUNDLE_FORMATS });
      return 0;
    case "migrate": {
      const databaseUrl = deps.env.DATABASE_URL?.trim();
      if (!databaseUrl) return fail("database_url_required");
      try {
        const result = await deps.migrate(databaseUrl);
        print({
          ok: true,
          version: API_VERSION,
          applied: result.applied,
          total: result.total,
          tables: result.tables.length,
        });
        return 0;
      } catch (error) {
        // The message names what failed; it never includes the connection string.
        return fail(
          `migration_failed:${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    case "import": {
      const databaseUrl = deps.env.DATABASE_URL?.trim();
      if (!databaseUrl) return fail("database_url_required");
      try {
        const subdomain =
          rest
            .find((arg) => arg.startsWith("--subdomain="))
            ?.slice("--subdomain=".length) ?? null;
        const report = await deps.importBundle(databaseUrl, {
          apply: rest.includes("--apply"),
          subdomain,
          paymentWebhooks: !rest.includes("--skip-payment-webhooks"),
        });
        print({ ok: report.status !== "blocked", version: API_VERSION, report });
        return report.status === "blocked" ? 1 : 0;
      } catch (error) {
        if (error instanceof BundleError) return fail(`${error.code}:${error.message}`);
        return fail(
          `import_failed:${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    default:
      deps.err(USAGE);
      return fail(`unknown_command:${command}`, 2);
  }
}

if (import.meta.main) {
  // process.exit drops stdout writes still pending, cutting off a long report
  // when stdout is a pipe. Setting the exit code lets the process end on its
  // own once everything is written.
  const code = await runInternalCli(process.argv.slice(2), {
    env: process.env,
    migrate: runMigrations,
    importBundle: async (databaseUrl, { apply, subdomain, paymentWebhooks }) => {
      const { importBundleFrom } = await import("./migrations/import-bundle.js");
      return importBundleFrom(process.stdin, {
        databaseUrl,
        apply,
        subdomain,
        paymentWebhooks,
        env: process.env,
      });
    },
    out: (line) => process.stdout.write(line),
    err: (line) => process.stderr.write(line),
  });
  process.exitCode = code;
}
