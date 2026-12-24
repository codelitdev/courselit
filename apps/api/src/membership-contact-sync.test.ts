import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import { liftExpiredCommunityBans } from "./community-moderation.js";
import * as schema from "./db/schema/index.js";
import { revokeLearnerMembership, upsertLearnerMembership } from "./learner-memberships.js";
import { queueMembershipContactSync } from "./membership-events.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

/** Contact filters read a copy of the memberships, refreshed by a queued sync (#1292). */
describe.serial("membership changes refresh the contact", () => {
  const clock = freezeRuntimeClock(new Date("2026-12-24T10:00:00.000Z"));
  let runtime: Awaited<ReturnType<typeof createPgliteRuntime>>;
  let schoolId: string;
  let schoolAccountId: string;

  beforeAll(async () => {
    runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    schoolId = world.schoolA.id;
    const [account] = await runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.schoolId, schoolId))
      .limit(1);
    schoolAccountId = account!.id;
    await runtime.db.delete(schema.schoolIntegrations);
    await runtime.db.insert(schema.schoolIntegrations).values({
      id: uuidv7(clock),
      schoolId,
      provider: "sendlit",
      server: "http://mail.test",
      externalId: world.schoolA.publicId,
      status: "ready",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
  });
  afterAll(() => runtime.close());

  const jobs = () =>
    runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, schoolId),
          eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
        ),
      );
  beforeEach(async () => {
    await runtime.db
      .delete(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"));
    await runtime.db.delete(schema.learnerMemberships);
  });

  const set = (
    status: "active" | "pending" | "expired",
    options: { silent?: boolean; entityType?: "product" | "community" } = {},
  ) =>
    upsertLearnerMembership(
      runtime.db,
      {
        schoolId,
        schoolAccountId,
        entityType: options.entityType ?? "product",
        entityId: "ent_1",
        status,
      },
      clock,
      { silent: options.silent },
    );

  it("queues one sync when access starts, for products and communities", async () => {
    for (const entityType of ["product", "community"] as const) await set("active", { entityType });
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toMatchObject({ schoolAccountId, reason: "membership_changed" });
  });

  it("queues one when access ends", async () => {
    const membership = await set("active");
    await runtime.db.delete(schema.integrationOutboxJobs);
    await revokeLearnerMembership(runtime.db, membership.id, "expired", clock);
    expect(await jobs()).toHaveLength(1);
  });

  it("also covers bulk changes that send no events", async () => {
    const membership = await set("active", { silent: true });
    expect(await jobs()).toHaveLength(1);
    await runtime.db.delete(schema.integrationOutboxJobs);
    await revokeLearnerMembership(runtime.db, membership.id, "expired", clock, { silent: true });
    expect(await jobs()).toHaveLength(1);
  });

  it("queues nothing while a checkout is pending or access doesn't change", async () => {
    await set("pending");
    await set("expired");
    await queueMembershipContactSync(runtime.db, {
      membership: { schoolId, schoolAccountId },
      previousStatus: "active",
      nextStatus: "active",
      clock,
    });
    expect(await jobs()).toHaveLength(0);
  });

  it("queues one when a suspension ends and access comes back", async () => {
    const membership = await set("active", { entityType: "community" });
    await runtime.db
      .update(schema.learnerMemberships)
      .set({
        status: "banned",
        statusBeforeBan: "active",
        bannedUntil: new Date("2026-12-24T09:00:00.000Z"),
      })
      .where(eq(schema.learnerMemberships.id, membership.id));
    await runtime.db.delete(schema.integrationOutboxJobs);
    await liftExpiredCommunityBans(runtime.db, { schoolId }, clock);
    expect(await jobs()).toHaveLength(1);
  });

  it("queues nothing for a school without a mailing integration", async () => {
    await runtime.db.delete(schema.schoolIntegrations);
    await set("active");
    expect(await jobs()).toHaveLength(0);
  });
});
