import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import { isLearnerActorId, listAuditEvents } from "./audit-log.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";

const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

describe("isLearnerActorId", () => {
  it("is true only for a school account's public id", () => {
    expect(isLearnerActorId("cnt_01a2684f9b197d5fa3c9909a41146c8d")).toBe(true);
    expect(isLearnerActorId("IbnLdCdzGZ0mlLXP4IIJ4kdFifh1xb8T")).toBe(false);
    expect(isLearnerActorId("system")).toBe(false);
  });
});

describe("listAuditEvents", () => {
  it("names learners from their school account, never another school's", async () => {
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";
    const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    openRuntimes.push(runtime);
    const world = await seedWorld(runtime, clock);
    const accounts = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "member@example.com"));
    const learnerA = accounts.find((account) => account.schoolId === world.schoolA.id)!;
    const ownerB = (
      await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.schoolId, world.schoolB.id))
    )[0]!;
    const event = (actorId: string, resourceId: string) => ({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      actorId,
      action: "learner.profile_updated",
      resourceType: "learner",
      resourceId,
      requestId: "req_test",
      createdAt: new Date(),
    });
    await runtime.db
      .insert(schema.auditEvents)
      .values([
        event(learnerA.publicId, "learner-a"),
        event(ownerB.publicId, "school-b-account"),
        event(world.owner.id, "team-member"),
      ]);

    const log = await listAuditEvents(runtime.db, {
      schoolId: world.schoolA.id,
      limit: 100,
      includeBilling: false,
    });
    if (!log.ok) throw new Error("audit log refused");
    const actorFor = (resourceId: string) =>
      log.value.items.find((item) => item.resourceId === resourceId)?.actor;
    expect(actorFor("learner-a")).toEqual({
      kind: "user",
      name: "Member",
      email: "member@example.com",
    });
    expect(actorFor("school-b-account")).toEqual({
      kind: "user",
      name: null,
      email: null,
    });
    expect(actorFor("team-member")?.email).toBe(world.owner.email);
  });
});
