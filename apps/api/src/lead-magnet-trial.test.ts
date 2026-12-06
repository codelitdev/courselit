import { describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { processNextSystemEmailJob } from "./integration-provisioning.js";
import { marketingQuotaFor } from "./marketing-quota.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { schoolPlan } from "./school-plan.js";
import { seedWorld } from "./seed.js";
import { addLiveDownloadFile } from "./test-download-files.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

/**
 * #1013: a lead magnet's delivery email is transactional, so a school on its
 * CourseLit trial (whose marketing quota is 0) still delivers it.
 */
async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "cloud" });
  const world = await seedWorld(runtime, clock);
  const school = world.schoolB;
  const now = clock.now();
  await runtime.db.insert(schema.schoolTrials).values({
    id: uuidv7(clock),
    userId: "trial-user",
    normalizedEmail: "trial@example.com",
    schoolId: school.id,
    startedAt: now,
    endsAt: new Date(now.getTime() + 14 * 86_400_000),
  });
  await runtime.db
    .delete(schema.schoolIntegrations)
    .where(eq(schema.schoolIntegrations.schoolId, school.id));
  await runtime.db.insert(schema.schoolIntegrations).values({
    id: uuidv7(clock),
    schoolId: school.id,
    provider: "sendlit",
    server: "http://sendlit.test",
    externalId: school.publicId,
    remoteTeamId: "team_b",
    encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
    status: "ready",
    createdAt: now,
    updatedAt: now,
  });
  const headers = { cookie: world.owner.sessionCookie, "x-school-id": school.publicId };
  const admin = (method: string, path: string, body?: unknown) =>
    dispatch(runtime, { method, path, headers, body });
  return { clock, runtime, world, school, admin };
}

describe("lead magnets during the CourseLit trial", () => {
  it("delivers the download as a transactional email the zero marketing quota can't block", async () => {
    const { clock, runtime, school, admin } = await setUp();
    try {
      const plan = await schoolPlan(
        { db: runtime.db, billing: runtime.billing.billing, mode: "cloud", clock },
        school.id,
      );
      expect(plan.kind).toBe("trial");
      expect(marketingQuotaFor(plan)).toBe(0);

      // What the wizard's "Free download for emails" saves: a download with
      // its one free plan, then the lead-magnet setting, then published.
      const created = await admin("POST", "/v1/products", {
        kind: "download",
        title: "Palette guide",
      });
      expect(created.status).toBe(201);
      const productId = (created.body as { id: string }).id;
      // The setting needs the free plan to exist first.
      expect((await admin("PATCH", `/v1/products/${productId}`, { leadMagnet: true })).status).toBe(
        400,
      );
      const freePlan = await admin("POST", `/v1/products/${productId}/plans`, {
        name: "Free",
        kind: "free",
        amountMinor: 0,
      });
      expect(freePlan.status).toBe(201);
      await addLiveDownloadFile(runtime.db, clock, productId);
      expect((await admin("PATCH", `/v1/products/${productId}`, { leadMagnet: true })).status).toBe(
        200,
      );
      expect(
        (await admin("PATCH", `/v1/products/${productId}`, { status: "published" })).status,
      ).toBe(200);

      const signedUp = await dispatch(runtime, {
        method: "POST",
        path: `/v1/public/${school.publicId}/lead-magnets`,
        headers: {},
        body: { productId, email: "visitor@example.com" },
      });
      expect(signedUp.status).toBe(200);

      // The team's new-learner alert is queued too; this is about the download.
      const jobs = (
        await runtime.db
          .select()
          .from(schema.integrationOutboxJobs)
          .where(eq(schema.integrationOutboxJobs.type, "send_system_email"))
      ).filter(
        (job) => (job.payload as SendSchoolEmailPayload).to === "visitor@example.com",
      );
      expect(jobs).toHaveLength(1);
      const payload = jobs[0]!.payload as SendSchoolEmailPayload;
      expect(payload.stream).toBe("transactional");
      expect(jobs[0]!.provider).toBe("system");
      // Queued to go now, not deferred.
      expect(jobs[0]!.nextAttemptAt.getTime()).toBe(clock.now().getTime());

      const sent: Array<Record<string, unknown>> = [];
      for (let job = 0; job < 5; job += 1) {
        await processNextSystemEmailJob(runtime.db, clock, runtime.logger, async (message) => {
          sent.push(message as Record<string, unknown>);
          return "console";
        });
      }
      expect(sent.filter((message) => message.to === "visitor@example.com")).toEqual([
        expect.objectContaining({ to: "visitor@example.com", stream: "transactional" }),
      ]);
    } finally {
      await runtime.close();
    }
  });
});
