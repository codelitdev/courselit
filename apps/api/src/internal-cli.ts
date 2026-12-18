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
import { runMigrations, type MigrationResult } from "./db/run-migrations.js";
import { API_VERSION } from "./version.js";

/** v0 bundle formats `import` accepts. None until the importers ship. */
export const BUNDLE_FORMATS: readonly number[] = [];

export const USAGE = `Usage: courselit-internal <command>

Commands:
  migrate   Apply the database schema migrations (needs DATABASE_URL)
  version   Print this image's version and the bundle formats it accepts
  help      Show this help
`;

export type InternalCliDeps = {
  env: Record<string, string | undefined>;
  migrate: (databaseUrl: string) => Promise<MigrationResult>;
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
  if (rest.length > 0) return fail(`unexpected_arguments:${rest.join(" ")}`, 2);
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
        return fail(`migration_failed:${error instanceof Error ? error.message : String(error)}`);
      }
    }
    default:
      deps.err(USAGE);
      return fail(`unknown_command:${command}`, 2);
  }
}

if (import.meta.main) {
  const code = await runInternalCli(process.argv.slice(2), {
    env: process.env,
    migrate: runMigrations,
    out: (line) => process.stdout.write(line),
    err: (line) => process.stderr.write(line),
  });
  process.exit(code);
}
