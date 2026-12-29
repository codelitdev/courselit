import { sql } from "drizzle-orm";
import type { AppDb } from "./types.js";

/**
 * Makes the database refuse new background jobs, standing in for a worker that
 * stops just before it queues one. Returns what lets jobs in again.
 */
export async function refuseNewJobs(db: AppDb): Promise<() => Promise<void>> {
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION refuse_new_jobs() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'jobs refused'; END $$`);
  await db.execute(sql`
    CREATE TRIGGER refuse_new_jobs BEFORE INSERT ON integration_outbox_jobs
    FOR EACH ROW EXECUTE FUNCTION refuse_new_jobs()`);
  return async () => {
    await db.execute(sql`DROP TRIGGER refuse_new_jobs ON integration_outbox_jobs`);
    await db.execute(sql`DROP FUNCTION refuse_new_jobs()`);
  };
}
