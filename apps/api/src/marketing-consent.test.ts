import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { CLIENT_IP_HEADER } from "./auth/api-key-throttle.js";
import {
  consentAdminNames,
  queueSendLitContactSync,
  toContactConsentRecord,
} from "./contacts.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import {
  processNextIntegrationJob,
  type SendLitOperations,
} from "./integration-provisioning.js";
import { adminConsent, consentWording, personConsent } from "./marketing-consent.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import type { SendLitConsentEvent, SendLitContact } from "./sendlit-client.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

describe("consent details", () => {
  it("keeps the person's address, browser and the wording they saw", () => {
    expect(
      personConsent(
        "newsletter_signup",
        { [CLIENT_IP_HEADER]: "203.0.113.7", "user-agent": "Mozilla/5.0" },
        "  Join our\n newsletter ",
      ),
    ).toEqual({
      source: "newsletter_signup",
      actor: "contact",
      wording: "Join our newsletter",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0",
    });
  });

  it("leaves out an address the edge couldn't resolve and blank wording", () => {
    expect(
      personConsent("learner_profile", { [CLIENT_IP_HEADER]: "unknown" }, " "),
    ).toEqual({ source: "learner_profile", actor: "contact" });
  });

  it("cuts wording to what the mailing service keeps", () => {
    expect(consentWording("a".repeat(3_000))).toHaveLength(2_000);
    expect(consentWording("Title", undefined, "Subtitle")).toBe("Title Subtitle");
  });

  it("attributes an admin's change to the admin", () => {
    expect(adminConsent("admin_contact_edit", "user_1")).toEqual({
      source: "admin_contact_edit",
      actor: "app",
      externalActorId: "user_1",
    });
  });
});

describe("consent records for admins", () => {
  const event = (overrides: Partial<SendLitConsentEvent>): SendLitConsentEvent => ({
    consentEventId: "cev_1",
    action: "opt_in",
    channel: "api",
    source: "newsletter_signup",
    wording: "Join",
    recordedAt: "2026-03-01T00:00:00.000Z",
    consentedAt: null,
    actorType: "contact",
    actorUserId: null,
    apiKeyId: "tak_secret",
    externalActorId: null,
    ipAddress: "203.0.113.7",
    userAgent: "Mozilla/5.0",
    formId: null,
    doubleOptIn: null,
    importId: null,
    importConfirmed: null,
    ...overrides,
  });

  it("names who made each change, without the mailing service's own ids", () => {
    const record = toContactConsentRecord(event({}));
    expect(record).toMatchObject({ id: "cev_1", actor: "contact", adminId: null });
    expect(JSON.stringify(record)).not.toContain("tak_secret");

    expect(
      toContactConsentRecord(
        event({
          actorType: "api_key",
          externalActorId: "user_1",
          source: "admin_contact_edit",
        }),
        new Map([["user_1", "Ada Admin"]]),
      ),
    ).toMatchObject({ actor: "app", adminId: "user_1", adminName: "Ada Admin" });
    expect(
      toContactConsentRecord(
        event({ actorType: "system", channel: "suppression", action: "suppressed" }),
      ),
    ).toMatchObject({ actor: "system", action: "suppressed" });
  });
});

async function schoolWithMailing() {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    "test-secret-that-is-at-least-thirty-two-characters";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  runtime.sendLit = { server: "http://sendlit.test", provisioningApiKey: "dummy" };
  const world = await seedWorld(runtime, clock);
  const created = await createSchool(
    runtime.db,
    {
      name: "Consent School",
      subdomain: "consent-school",
      locale: "en",
      currency: "USD",
      principalId: world.owner.id,
      requestId: "req_consent",
    },
    clock,
  );
  if (!created.ok) throw new Error("school_creation_failed");
  const [school] = await runtime.db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.publicId, created.value.id));
  await runtime.db
    .update(schema.schoolIntegrations)
    .set({
      status: "ready",
      remoteTeamId: "sl_team_consent",
      encryptedTeamKey: encryptIntegrationSecret("sl_team_key_consent"),
    })
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, school!.id),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    );
  await runtime.db
    .delete(schema.integrationOutboxJobs)
    .where(eq(schema.integrationOutboxJobs.schoolId, school!.id));

  const calls: { create: any[]; update: any[] } = { create: [], update: [] };
  let existing: SendLitContact | null = null;
  const contact = (input: { email: string; subscribed?: boolean }): SendLitContact => ({
    contactId: "cnt_remote",
    email: input.email,
    name: null,
    subscribed: input.subscribed ?? true,
    tags: [],
    customFields: {},
    unsubscribeToken: "tok",
    createdAt: clock.now().toISOString(),
    updatedAt: clock.now().toISOString(),
  });
  const ops: SendLitOperations = {
    provisionTeam: async () => {
      throw new Error("unused");
    },
    rotateKey: async () => {
      throw new Error("unused");
    },
    listContacts: async () => ({ items: existing ? [existing] : [], total: 0 }),
    createContact: async (_key, input) => {
      calls.create.push(input);
      return contact(input);
    },
    updateContact: async (_key, contactId, input) => {
      calls.update.push(input);
      return { ...contact({ email: "x@example.com" }), contactId, ...input };
    },
  };
  const runJobs = async () => {
    while (
      await processNextIntegrationJob(runtime.db, clock, runtime.logger, ops, {
        server: "http://sendlit.test",
        provisioningApiKey: "dummy",
      })
    ) {}
  };
  const account = async (email: string) =>
    (
      await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, school!.id),
            eq(schema.schoolAccounts.email, email),
          ),
        )
    )[0]!;
  return {
    runtime,
    clock,
    world,
    school: school!,
    calls,
    runJobs,
    account,
    setExisting: (value: SendLitContact | null) => {
      existing = value;
    },
  };
}

describe("subscription consent reaches the mailing service", () => {
  it("records a newsletter signup with the wording, address and browser", async () => {
    const t = await schoolWithMailing();
    const res = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/public/${t.school.publicId}/newsletter/subscribe`,
      headers: {
        "content-type": "application/json",
        [CLIENT_IP_HEADER]: "198.51.100.4",
        "user-agent": "Mozilla/5.0 (Test)",
      },
      body: {
        email: "fan@example.com",
        consentWording: "Get our newsletter. One email a week.",
      },
    });
    expect(res.status).toBe(200);
    await t.runJobs();

    expect(t.calls.create).toEqual([
      expect.objectContaining({
        email: "fan@example.com",
        subscribed: true,
        consent: {
          source: "newsletter_signup",
          actor: "contact",
          wording: "Get our newsletter. One email a week.",
          ipAddress: "198.51.100.4",
          userAgent: "Mozilla/5.0 (Test)",
        },
      }),
    ]);
    // Created in the wanted state: the follow-up update records nothing more.
    expect(t.calls.update[0]).not.toHaveProperty("subscribed");
    expect(t.calls.update[0]).not.toHaveProperty("consent");
    await t.runtime.close();
  }, 30000);

  it("adds someone who never opted in unsubscribed, with no consent", async () => {
    const t = await schoolWithMailing();
    const member = await t.account(t.world.owner.email);
    await queueSendLitContactSync(t.runtime.db, {
      schoolId: t.school.id,
      schoolAccountId: member.id,
      reason: "learner_login",
      clock: t.clock,
    });
    await t.runJobs();

    expect(t.calls.create).toHaveLength(1);
    expect(t.calls.create[0]).toMatchObject({ subscribed: false });
    expect(t.calls.create[0]).not.toHaveProperty("consent");
    expect(t.calls.update[0]).not.toHaveProperty("subscribed");
    await t.runtime.close();
  }, 30000);

  it("sends the latest choice's consent when changing an existing contact", async () => {
    const t = await schoolWithMailing();
    const member = await t.account(t.world.owner.email);
    t.setExisting({
      contactId: "cnt_remote",
      email: member.email,
      name: null,
      subscribed: false,
      tags: [],
      customFields: {},
      unsubscribeToken: "tok",
      createdAt: null,
      updatedAt: null,
    });
    await queueSendLitContactSync(t.runtime.db, {
      schoolId: t.school.id,
      schoolAccountId: member.id,
      subscribed: false,
      consent: adminConsent("admin_contact_edit", "user_1"),
      clock: t.clock,
    });
    await queueSendLitContactSync(t.runtime.db, {
      schoolId: t.school.id,
      schoolAccountId: member.id,
      subscribed: true,
      consent: { source: "learner_profile", actor: "contact" },
      clock: t.clock,
    });
    // A sync with no choice keeps the pending choice and its consent.
    await queueSendLitContactSync(t.runtime.db, {
      schoolId: t.school.id,
      schoolAccountId: member.id,
      reason: "profile_updated",
      clock: t.clock,
    });
    await t.runJobs();

    expect(t.calls.create).toEqual([]);
    expect(t.calls.update).toEqual([
      expect.objectContaining({
        subscribed: true,
        consent: { source: "learner_profile", actor: "contact" },
      }),
    ]);
    await t.runtime.close();
  }, 30000);

  it("names the school's admins behind consent changes", async () => {
    const t = await schoolWithMailing();
    const owner = await t.account(t.world.owner.email);
    const names = await consentAdminNames(t.runtime.db, t.school.id, [
      {
        actorType: "api_key",
        externalActorId: owner.userId,
      } as SendLitConsentEvent,
      { actorType: "contact", externalActorId: "spoofed" } as SendLitConsentEvent,
    ]);
    expect([...names.entries()]).toEqual([[owner.userId, owner.displayName]]);
    await t.runtime.close();
  }, 30000);
});

describe("tags set before a contact is linked to the mailing service", () => {
  it("reach it with the contact's sync, along with the subscription", async () => {
    const t = await schoolWithMailing();
    const originalFetch = globalThis.fetch;
    const { SENDLIT_SERVER, SENDLIT_ORGANIZATION_API_KEY } = process.env;
    try {
      const admin = {
        cookie: t.world.owner.sessionCookie,
        "x-school-id": t.school.publicId,
      };
      const created = await dispatch(t.runtime, {
        method: "POST",
        path: "/v1/contacts",
        headers: admin,
        body: { email: "new@example.com", name: "New", subscribedToUpdates: true },
      });
      expect(created.status).toBe(201);
      const path = `/v1/contacts/${(created.body as { id: string }).id}/marketing`;
      const setTags = (tags: string[]) =>
        dispatch(t.runtime, { method: "PATCH", path, headers: admin, body: { tags } });
      const pending = async () =>
        (
          await t.runtime.db
            .select()
            .from(schema.integrationOutboxJobs)
            .where(eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"))
        ).filter((job) => job.status === "pending");

      expect((await setTags(["old"])).status).toBe(200);
      const saved = await setTags(["vip", "beta"]);
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ tags: ["vip", "beta"] });

      // A sync without tags keeps the waiting list.
      const account = await t.account("new@example.com");
      const queueSync = (tags?: string[]) =>
        queueSendLitContactSync(t.runtime.db, {
          schoolId: t.school.id,
          schoolAccountId: account.id,
          tags,
          reason: "profile_updated",
          clock: t.clock,
        });
      await queueSync();
      expect(await pending()).toHaveLength(1);
      await t.runJobs();

      expect(t.calls.create).toEqual([expect.objectContaining({ subscribed: true })]);
      expect(t.calls.update).toEqual([
        expect.objectContaining({ tags: ["vip", "beta"] }),
      ]);

      // The contact is linked now, so it is read and updated directly.
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            contactId: "cnt_remote",
            email: "new@example.com",
            name: null,
            subscribed: true,
            tags: ["fresh"],
            customFields: {},
            unsubscribeToken: "tok",
            createdAt: null,
            updatedAt: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch;

      // Later syncs leave the tags alone.
      await queueSync();
      await t.runJobs();
      expect(t.calls.update).toHaveLength(2);
      expect(t.calls.update.at(-1)).not.toHaveProperty("tags");

      // Newer tags sent directly win over a list still waiting for a retry.
      await queueSync(["stale"]);
      process.env.SENDLIT_SERVER = "http://sendlit.test";
      process.env.SENDLIT_ORGANIZATION_API_KEY = "dummy";
      expect((await setTags(["fresh"])).body).toMatchObject({ tags: ["fresh"] });
      const [waiting] = await pending();
      expect(waiting!.payload).toMatchObject({ schoolAccountId: account.id });
      expect(waiting!.payload).not.toHaveProperty("tags");
    } finally {
      globalThis.fetch = originalFetch;
      for (const [name, value] of Object.entries({
        SENDLIT_SERVER,
        SENDLIT_ORGANIZATION_API_KEY,
      })) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await t.runtime.close();
    }
  }, 30000);

  it("can clear every tag", async () => {
    const t = await schoolWithMailing();
    const member = await t.account(t.world.owner.email);
    await queueSendLitContactSync(t.runtime.db, {
      schoolId: t.school.id,
      schoolAccountId: member.id,
      tags: [],
      clock: t.clock,
    });
    await t.runJobs();
    expect(t.calls.update).toEqual([expect.objectContaining({ tags: [] })]);
    await t.runtime.close();
  }, 30000);
});
