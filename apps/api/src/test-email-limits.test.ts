import { afterEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { reserveTestEmails, TEST_EMAILS_PER_DAY } from "./test-email-limits.js";
import { movableClock } from "./test-trial-fixtures.js";

const openRuntimes: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

async function setUp() {
  const clock = movableClock(new Date("2026-03-10T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const send = (count: number, schoolId = world.schoolA.id) =>
    reserveTestEmails(runtime.db, { schoolId, userId: "user", count }, clock);
  return { clock, runtime, world, send };
}

describe("test email limits", () => {
  it("counts each address against the school's day", async () => {
    const { clock, world, send } = await setUp();
    for (let sent = 0; sent < TEST_EMAILS_PER_DAY - 2; sent += 4) {
      expect((await send(4)).ok).toBe(true);
    }
    // Two are left: too few for three, enough for two.
    expect(await send(3)).toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        safeDetails: {
          reason: "test_email_limit",
          limit: TEST_EMAILS_PER_DAY,
          remaining: 2,
          retryAfterSeconds: 24 * 60 * 60,
        },
      },
    });
    expect((await send(2)).ok).toBe(true);
    expect((await send(1)).ok).toBe(false);
    expect((await send(1, world.schoolB.id)).ok).toBe(true);
    clock.advance(24 * 60 * 60 * 1000 + 1);
    expect((await send(5)).ok).toBe(true);
  });

  it("gives back a test that wasn't sent", async () => {
    const { runtime, send } = await setUp();
    const test = await send(5);
    if (test.ok) await test.release();
    expect(await runtime.db.select().from(schema.rateLimitEvents)).toEqual([]);
  });

  it("sends none for a school without a plan yet", async () => {
    const { runtime, world, send } = await setUp();
    await runtime.db
      .update(schema.schools)
      .set({ status: "pending_checkout" })
      .where(eq(schema.schools.id, world.schoolA.id));
    expect(await send(1)).toMatchObject({
      ok: false,
      error: { code: "forbidden", safeDetails: { reason: "school_unavailable" } },
    });
  });
});
