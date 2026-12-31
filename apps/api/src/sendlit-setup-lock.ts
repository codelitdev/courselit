import { sql } from "drizzle-orm";
import type { AppDb } from "./types.js";

/**
 * Runs a school's mailing team setup alone. Creating a team key revokes the
 * one before it, so two setups at once (a page and the worker, or two
 * requests of one page) could leave the school with a revoked key. `run` must
 * read the integration itself: the setup before it may have finished it.
 *
 * What `run` saved is kept when it throws, so a retry resumes with that team.
 */
export async function withSendLitSetupLock<T>(
  db: AppDb,
  schoolId: string,
  run: (tx: AppDb) => Promise<T>,
): Promise<T> {
  const outcome = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    // Released with the transaction, whichever way it ends.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`sendlit-setup:${schoolId}`}))`,
    );
    try {
      return { ok: true as const, value: await run(tx) };
    } catch (error) {
      return { ok: false as const, error };
    }
  });
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
