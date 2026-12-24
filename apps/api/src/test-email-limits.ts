import { type Clock, type PlatformError, uuidv7 } from "@codelitdev/platform";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { rateLimitedError, windowRetryAfterSeconds } from "./rate-limit-retry.js";
import { schoolSendsMail, schoolStateError } from "./school-state.js";
import type { AppDb } from "./types.js";

/**
 * Test copies of broadcast and sequence emails go to any address and don't
 * count toward the school's marketing email, so each school sends at most this
 * many a day, one per address, on every plan.
 */
export const TEST_EMAILS_PER_DAY = 50;

const DAY_MS = 24 * 60 * 60 * 1000;
const SCOPE = "test_email";

/**
 * Takes `count` of the school's test emails for the day, or says why it can't.
 * `release` gives them back when the test wasn't sent.
 */
export async function reserveTestEmails(
  db: AppDb,
  input: { schoolId: string; userId: string; count: number },
  clock: Clock,
): Promise<
  { ok: true; release: () => Promise<void> } | { ok: false; error: PlatformError }
> {
  return db.transaction(async (tx) => {
    // The lock makes tests sent at once count each other.
    const [school] = await tx
      .select({ status: schema.schools.status })
      .from(schema.schools)
      .where(eq(schema.schools.id, input.schoolId))
      .for("update");
    if (!school || !schoolSendsMail(school.status, "transactional")) {
      return {
        ok: false,
        error: schoolStateError(school?.status ?? "deleted"),
      } as const;
    }
    const now = clock.now();
    const sent = await tx
      .select({ createdAt: schema.rateLimitEvents.createdAt })
      .from(schema.rateLimitEvents)
      .where(
        and(
          eq(schema.rateLimitEvents.schoolId, input.schoolId),
          eq(schema.rateLimitEvents.scope, SCOPE),
          gte(schema.rateLimitEvents.createdAt, new Date(now.getTime() - DAY_MS)),
        ),
      )
      .orderBy(asc(schema.rateLimitEvents.createdAt));
    const remaining = Math.max(0, TEST_EMAILS_PER_DAY - sent.length);
    if (input.count > remaining) {
      return {
        ok: false,
        error: rateLimitedError(
          "test_email_limit",
          windowRetryAfterSeconds(
            sent.map((row) => new Date(row.createdAt)),
            TEST_EMAILS_PER_DAY - input.count + 1,
            DAY_MS,
            now,
          ),
          { limit: TEST_EMAILS_PER_DAY, remaining },
        ),
      } as const;
    }
    const events = Array.from({ length: input.count }, () => ({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      userId: input.userId,
      scope: SCOPE,
      action: "send",
      subjectId: input.schoolId,
      fingerprint: null,
      createdAt: now,
    }));
    await tx.insert(schema.rateLimitEvents).values(events);
    return {
      ok: true,
      release: async () => {
        await db.delete(schema.rateLimitEvents).where(
          inArray(
            schema.rateLimitEvents.id,
            events.map((event) => event.id),
          ),
        );
      },
    } as const;
  });
}
