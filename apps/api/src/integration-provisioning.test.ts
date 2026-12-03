import { describe, expect, it } from "bun:test";
import { COURSELIT_PERMISSIONS } from "@courselit/api-contract";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  effectiveTeamPermissions,
  processNextIntegrationJob,
  type SendLitOperations,
} from "./integration-provisioning.js";
import { signUpLearner } from "./test-learner-auth.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import { SendLitApiError } from "./sendlit-client.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

describe("effectiveTeamPermissions", () => {
  it("gives a contact outside the team no permissions", () => {
    expect(effectiveTeamPermissions(undefined)).toEqual([]);
  });

  it("gives an owner every permission", () => {
    expect(effectiveTeamPermissions({ isOwner: true, permissions: [] })).toEqual([
      ...COURSELIT_PERMISSIONS,
    ]);
  });

  it("gives a member their grants plus what they imply", () => {
    const permissions = effectiveTeamPermissions({
      isOwner: false,
      permissions: ["contacts:write"],
    });
    expect(permissions).toEqual(
      expect.arrayContaining(["contacts:write", "contacts:read"]),
    );
    expect(permissions).not.toContain("contacts:delete");
  });
});

describe("CourseLit website provisioning", () => {
  it("creates the website in the school transaction without an integration job", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";

    const created = await createSchool(
      runtime.db,
      {
        name: "Website School",
        subdomain: "website-school",
        locale: "en",
        currency: "USD",
        principalId: world.owner.id,
        requestId: "request-1",
      },
      clock,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("school_creation_failed");
    const [school] = await runtime.db
      .select({ id: schema.schools.id })
      .from(schema.schools)
      .where(eq(schema.schools.publicId, created.value.id));

    const [settings] = await runtime.db
      .select()
      .from(schema.websiteSettings)
      .where(eq(schema.websiteSettings.schoolId, school!.id));
    expect(settings?.sharedWidgets.header.name).toBe("header");

    const pages = await runtime.db
      .select({
        slug: schema.websitePages.slug,
        communityId: schema.websitePages.communityId,
        publishedAt: schema.websitePages.publishedAt,
      })
      .from(schema.websitePages)
      .where(eq(schema.websitePages.schoolId, school!.id));
    expect(pages.map((page) => page.slug).sort()).toEqual([
      "",
      "community",
      "privacy",
      "terms",
    ]);
    // Terms and Privacy start as unpublished drafts the creator writes later.
    const publishedSlugs = pages
      .filter((page) => page.publishedAt !== null)
      .map((page) => page.slug)
      .sort();
    expect(publishedSlugs).toEqual(["", "community"]);
    expect(pages.find((page) => page.slug === "community")?.communityId).toBeTruthy();

    const jobs = await runtime.db
      .select({ type: schema.integrationOutboxJobs.type })
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.schoolId, school!.id));
    expect(jobs.map((job) => job.type)).toEqual(["provision_sendlit"]);
    await runtime.close();
  }, 20000);
});

describe("CourseLit SendLit provisioning", () => {
  it("provisions a SendLit team and stores the encrypted team key", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";

    const created = await createSchool(
      runtime.db,
      {
        name: "SendLit School",
        subdomain: "sendlit-school",
        locale: "en",
        currency: "USD",
        principalId: world.owner.id,
        requestId: "request-sendlit-1",
      },
      clock,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("school_creation_failed");

    const provisioned: Array<{
      name: string;
      sender?: { fromName?: string; replyTo?: string };
      quota?: { monthlyLimit?: number | null };
    }> = [];
    const quotas: Array<{ teamId: string; monthlyLimit: number | null }> = [];
    const sendLitOperations: SendLitOperations = {
      provisionTeam: async (input) => {
        provisioned.push(input);
        return {
          teamId: "sl_team_1",
          externalId: input.externalId,
          name: input.name,
          created: true,
          deliverySource: { type: "organization" },
          apiKey: "sl_live_key_999",
        };
      },
      rotateKey: async () => ({
        name: "courselit",
        keyId: "key_1",
        keyPrefix: "sl_live_rotat",
        key: "sl_live_rotated_key",
      }),
      updateTeamQuota: async (teamId, quota) => {
        quotas.push({ teamId, monthlyLimit: quota.monthlyLimit });
      },
    };

    const processed = await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      sendLitOperations,
      { server: "http://127.0.0.1:4101", provisioningApiKey: "sl_org_live_test" },
    );
    expect(processed).toBe(true);
    // Its email goes out under the school's name, not the shared account's.
    expect(provisioned[0]?.sender?.fromName).toBe("SendLit School");
    // Replies to its marketing email reach the school's owner.
    expect(provisioned[0]?.sender?.replyTo).toBe(world.owner.email);
    // A new team never starts unlimited (S20): provisioned with the smallest
    // quota SendLit accepts, then set to 0 before it is marked ready.
    expect(provisioned[0]?.quota).toEqual({ monthlyLimit: 1 });
    expect(quotas).toEqual([{ teamId: "sl_team_1", monthlyLimit: 0 }]);

    const [ready] = await runtime.db
      .select()
      .from(schema.schoolIntegrations)
      .where(
        and(
          eq(schema.schoolIntegrations.externalId, created.value.id),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );
    expect(ready).toMatchObject({ status: "ready", remoteTeamId: "sl_team_1" });
    expect(ready!.encryptedTeamKey).not.toContain("sl_live_key_999");
    // The plan sync that sets the real allowance is queued with the ready mark.
    const syncJobs = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, ready!.schoolId),
          eq(schema.integrationOutboxJobs.type, "sync_plan_features"),
        ),
      );
    expect(syncJobs).toHaveLength(1);
    await runtime.close();
  }, 20000);

  it("keeps a new team when a later step fails, and resumes with it instead of creating another", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";
    const created = await createSchool(
      runtime.db,
      {
        name: "Retry School",
        subdomain: "retry-school",
        locale: "en",
        currency: "USD",
        principalId: world.owner.id,
        requestId: "request-sendlit-retry",
      },
      clock,
    );
    if (!created.ok) throw new Error("school_creation_failed");

    let creates = 0;
    let quotaFails = true;
    const sendLitOperations: SendLitOperations = {
      provisionTeam: async (input) => {
        creates += 1;
        return {
          teamId: "sl_team_retry",
          externalId: input.externalId,
          name: input.name,
          created: true,
          deliverySource: { type: "organization" },
          // SendLit hands over the key only here, when it creates the team.
          apiKey: "sl_live_key_once",
        };
      },
      rotateKey: async () => ({
        name: "courselit",
        keyId: "key_1",
        keyPrefix: "sl_live_rotat",
        key: "sl_live_rotated_key",
      }),
      updateTeamQuota: async () => {
        if (quotaFails)
          throw new Error("SendLit API error 403: organization_scope_required");
      },
    };
    const config = {
      server: "http://127.0.0.1:4101",
      provisioningApiKey: "sl_org_live_test",
    };
    const integration = async () =>
      (
        await runtime.db
          .select()
          .from(schema.schoolIntegrations)
          .where(
            and(
              eq(schema.schoolIntegrations.externalId, created.value.id),
              eq(schema.schoolIntegrations.provider, "sendlit"),
            ),
          )
      )[0]!;

    await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      sendLitOperations,
      config,
    );
    // The quota step failed, but the team and its one-time key are kept.
    const afterFailure = await integration();
    expect(afterFailure.remoteTeamId).toBe("sl_team_retry");
    expect(afterFailure.encryptedTeamKey).toBeTruthy();
    expect(afterFailure.status).not.toBe("ready");

    quotaFails = false;
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ nextAttemptAt: clock.now() })
      .where(eq(schema.integrationOutboxJobs.type, "provision_sendlit"));
    await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      sendLitOperations,
      config,
    );
    expect(creates).toBe(1);
    expect(await integration()).toMatchObject({
      status: "ready",
      remoteTeamId: "sl_team_retry",
    });
    await runtime.close();
  }, 20000);

  it("syncs new learner contact to SendLit via outbox with deferred retries if SendLit is unavailable", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";

    const created = await createSchool(
      runtime.db,
      {
        name: "Sync Contact School",
        subdomain: "sync-contact-school",
        locale: "en",
        currency: "USD",
        principalId: world.owner.id,
        requestId: "request-sync-1",
      },
      clock,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("school_creation_failed");

    const [initialIntegration] = await runtime.db
      .select()
      .from(schema.schoolIntegrations)
      .where(
        and(
          eq(schema.schoolIntegrations.externalId, created.value.id),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );
    const internalSchoolId = initialIntegration!.schoolId;

    // Put SendLit integration into ready state with encrypted team key
    await runtime.db
      .update(schema.schoolIntegrations)
      .set({
        status: "ready",
        remoteTeamId: "sl_team_test",
        encryptedTeamKey: encryptIntegrationSecret("sl_team_key_123"),
      })
      .where(
        and(
          eq(schema.schoolIntegrations.schoolId, internalSchoolId),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );

    // Delete the initial provision job so only contact sync jobs are processed
    await runtime.db
      .delete(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.schoolId, internalSchoolId));

    // Sign up a new learner
    const signedUp = await signUpLearner(
      runtime.db,
      {
        email: "alice.learner@example.com",
        password: "securepassword123",
        name: "Alice Learner",
        schoolPublicId: created.value.id,
      },
      clock,
      "req-learner-signup",
    );
    expect(signedUp.ok).toBe(true);

    // Verify outbox job was enqueued
    const [contactJob] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, internalSchoolId),
          eq(schema.integrationOutboxJobs.provider, "sendlit"),
          eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
        ),
      );
    expect(contactJob).toBeDefined();
    expect(contactJob.payload).toMatchObject({
      schoolAccountId: expect.any(String),
      ensureSubscribed: true,
      reason: "learner_signup",
    });
    expect(contactJob.status).toBe("pending");

    // 1. Attempt sync when SendLit is down (503 Service Unavailable)
    let syncAttempts = 0;
    const syncedContacts: Array<{
      email: string;
      name?: string;
      subscribed?: boolean;
    }> = [];
    const updatedContacts: Array<any> = [];

    const sendLitOps: SendLitOperations = {
      provisionTeam: async () => ({
        teamId: "sl_team_test",
        externalId: created.value.id,
        name: "Test",
        created: true,
        deliverySource: { type: "organization" },
        apiKey: "sl_live_key",
      }),
      rotateKey: async () => ({
        name: "courselit",
        keyId: "kid_1",
        keyPrefix: "sl_live_key",
        key: "sl_live_key",
      }),
      listContacts: async () => ({ items: [], total: 0 }),
      createContact: async (_key, input) => {
        syncAttempts += 1;
        if (syncAttempts === 1) {
          throw new SendLitApiError("SendLit is temporarily unavailable", 503, true);
        }
        syncedContacts.push(input);
        return {
          contactId: "cnt_alice_1",
          email: input.email,
          name: input.name ?? null,
          subscribed: true,
          tags: [],
          customFields: {},
          unsubscribeToken: "tok_1",
          createdAt: clock.now().toISOString(),
          updatedAt: clock.now().toISOString(),
        };
      },
      updateContact: async (_key, contactId, input) => {
        updatedContacts.push({ contactId, ...input });
        return {
          contactId,
          email: "alice.learner@example.com",
          name: input.name ?? null,
          subscribed: input.subscribed ?? true,
          tags: input.tags ?? [],
          customFields: input.customFields ?? {},
          unsubscribeToken: "tok_1",
          createdAt: clock.now().toISOString(),
          updatedAt: clock.now().toISOString(),
        };
      },
    };

    // First worker run fails gracefully and sets exponential backoff
    const processedFirst = await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      sendLitOps,
      { server: "http://sendlit.test", provisioningApiKey: "dummy_provisioning_key" },
    );
    expect(processedFirst).toBe(true);

    const [retryingJob] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.id, contactJob.id));
    expect(retryingJob.status).toBe("pending");
    expect(retryingJob.attempts).toBe(1);
    expect(retryingJob.lastError).toContain("SendLit is temporarily unavailable");

    // 2. Second worker run after SendLit recovers
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ nextAttemptAt: clock.now() })
      .where(eq(schema.integrationOutboxJobs.id, contactJob.id));

    const processedSecond = await processNextIntegrationJob(
      runtime.db,
      clock,
      runtime.logger,
      sendLitOps,
      { server: "http://sendlit.test", provisioningApiKey: "dummy_provisioning_key" },
    );
    expect(processedSecond).toBe(true);

    const [doneJob] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.id, contactJob.id));
    expect(doneJob.status).toBe("done");
    expect(doneJob.attempts).toBe(1);
    // The signup opted in, so the contact is created subscribed and the
    // follow-up update leaves the subscription alone.
    expect(syncedContacts).toEqual([
      { email: "alice.learner@example.com", name: "Alice Learner", subscribed: true },
    ]);
    expect(updatedContacts[0]).not.toHaveProperty("subscribed");
    expect(updatedContacts[0]).toMatchObject({
      contactId: "cnt_alice_1",
      name: "Alice Learner",
      customFields: expect.objectContaining({
        "courselit.isCommunityMember": "false",
        "courselit.permissions": [],
        "courselit.productIds": [],
      }),
    });

    await runtime.close();
  }, 20000);
});
