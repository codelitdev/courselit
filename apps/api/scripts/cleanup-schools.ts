/**
 * Deletes lapsed schools for good. Run by a person on the API server, with the
 * API's environment; nothing schedules it. See src/school-cleanup.ts for what
 * it deletes and keeps, and `bun run schools:cleanup --help` for how to run it.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { composeBilling } from "../src/billing.js";
import * as billingSchema from "../src/db/schema/billing.generated.js";
import * as schema from "../src/db/schema/index.js";
import { createMediaLitClientFromEnv } from "../src/media-lit-client.js";
import { configurePlanLimits, readPlanLimits } from "../src/plan-limits-config.js";
import { parseCleanupArgs, runCleanup, USAGE } from "../src/school-cleanup-cli.js";
import { sendLitConfig } from "../src/sendlit-client.js";
import type { AppDb } from "../src/types.js";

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
