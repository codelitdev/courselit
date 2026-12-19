/**
 * `courselit-internal import`: reads a migration bundle from stdin and
 * imports its school into the installation's database (school-import.ts).
 */
import { systemClock } from "@codelitdev/platform";
import { readBundle } from "@courselit/migration-bundle";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Readable } from "node:stream";
import * as billingSchema from "../db/schema/billing.generated.js";
import * as schema from "../db/schema/index.js";
import { superAdminEmail } from "../schools.js";
import type { AppDb } from "../types.js";
import { importSchoolBundle, type SchoolImportReport } from "./school-import.js";

export async function importBundleFrom(
  input: Readable,
  options: { databaseUrl: string; apply: boolean; env: Record<string, string | undefined> },
): Promise<SchoolImportReport> {
  // Read and check the whole bundle before touching the database.
  const bundle = await readBundle(input);
  const pool = new Pool({ connectionString: options.databaseUrl, max: 1 });
  try {
    const db = drizzle(pool, { schema: { ...schema, ...billingSchema } }) as unknown as AppDb;
    return await importSchoolBundle(db, {
      bundle,
      clock: systemClock,
      mode: options.apply ? "apply" : "dry_run",
      oneSchool: options.env.BILLING_MODE === "oss",
      superAdminEmail: superAdminEmail(options.env.SUPER_ADMIN_EMAIL),
    });
  } finally {
    await pool.end();
  }
}
