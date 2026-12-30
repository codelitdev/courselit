/**
 * Deletes lapsed schools for good. Run by a person on the API server, with the
 * API's environment; nothing schedules it. See src/school-cleanup.ts for what
 * it deletes and keeps, and `bun run schools:cleanup --help` for how to run it.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { composeBilling } from "../src/billing.js";
import * as billingSchema from "../src/db/schema/billing.generated.js";
import * as schema from "../src/db/schema/index.js";
import { createMediaLitClientFromEnv } from "../src/media-lit-client.js";
import { configurePlanLimits, readPlanLimits } from "../src/plan-limits-config.js";
import { parseCleanupArgs, runCleanup, USAGE } from "../src/school-cleanup-cli.js";
import { sendLitConfig } from "../src/sendlit-client.js";
import type { AppDb } from "../src/types.js";

/** Any constant works; it only has to be the same for every run. */
const RUN_LOCK_KEY = 7_204_311_906;

const fail = (error: unknown): never => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
};

let command: ReturnType<typeof parseCleanupArgs>;
try {
  command = parseCleanupArgs(process.argv.slice(2));
} catch (error) {
  console.error(USAGE);
  fail(error);
}
if (command! === "help") {
  console.log(USAGE);
  process.exit(0);
}
if (process.env.BILLING_MODE === "oss") {
  fail("A self-hosted installation has no plans, so none of its schools lapses.");
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) fail("DATABASE_URL_REQUIRED");

// Two runs at once would each take a login or a file their schools share for
// one the other school still uses, and neither would delete it. The lock goes
// with the connection, so a killed run doesn't keep it.
if (command!.delete) {
  const lock = new Client({ connectionString: databaseUrl, keepAlive: true });
  lock.on("error", (error) => fail(`Lost the lock on the database: ${error.message}`));
  await lock.connect();
  const { rows } = await lock.query<{ locked: boolean }>(
    "select pg_try_advisory_lock($1) as locked",
    [RUN_LOCK_KEY],
  );
  if (!rows[0]?.locked) fail("Another run is deleting schools. Wait for it to finish.");
}

const pool = new Pool({ connectionString: databaseUrl });
let code = 2;
try {
  const db = drizzle(pool, { schema: { ...schema, ...billingSchema } }) as unknown as AppDb;
  const clock = { now: () => new Date() };
  configurePlanLimits(readPlanLimits(process.env));
  const { billing } = await composeBilling(db, clock, {
    mode: "cloud",
    webOrigin: process.env.WEB_ORIGIN,
  });
  code = await runCleanup(
    command!,
    { db, clock, billing, sendLit: sendLitConfig() },
    { out: (line) => console.log(line), mediaLit: () => createMediaLitClientFromEnv() },
  );
} catch (error) {
  console.error(error);
} finally {
  await pool.end();
}
process.exit(code);
