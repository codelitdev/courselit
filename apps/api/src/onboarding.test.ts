import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { sendLitEmail, sendLitSequence } from "./sendlit-test-support.js";
import { checkSchoolSubdomain, isWelcomeSequence } from "./onboarding.js";
import { createSchool } from "./schools.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

async function setup(billingMode?: "oss") {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, ...(billingMode ? { billingMode } : {}) });
  const world = await seedWorld(runtime, clock);
  return { runtime, world };
}

function owner(world: SeededWorld, schoolId = world.schoolA.publicId) {
  return { cookie: world.owner.sessionCookie, "x-school-id": schoolId };
}

type Onboarding = {
  status: string;
  step: string;
  draft: Record<string, unknown>;
  checklistHidden: boolean;
  resumePromptHidden: boolean;
  checklist: Array<{ key: string; done: boolean }>;
  billing: { required: boolean; entitled: boolean; paid: boolean; trialEndsAt: string | null };
};

const done = (state: Onboarding, key: string) =>
  state.checklist.find((item) => item.key === key)?.done;

describe("isWelcomeSequence", () => {
  const active = {
    status: "active",
    triggerType: "subscriber:added",
    emails: [{ published: false }, { published: true }],
  };

  it("is an active sequence for someone new with a published email", () => {
    expect(isWelcomeSequence(active)).toBe(true);
    expect(isWelcomeSequence({ ...active, triggerType: "community:joined" })).toBe(
      true,
    );
    expect(isWelcomeSequence({ ...active, triggerType: "product:purchased" })).toBe(
      true,
    );
  });

  it("is not a paused one, one for something else, or one without a published email", () => {
    expect(isWelcomeSequence({ ...active, status: "paused" })).toBe(false);
    expect(isWelcomeSequence({ ...active, triggerType: "community:left" })).toBe(false);
    expect(isWelcomeSequence({ ...active, triggerType: null })).toBe(false);
    expect(isWelcomeSequence({ ...active, emails: [{ published: false }] })).toBe(
      false,
    );
    expect(isWelcomeSequence({ ...active, emails: undefined })).toBe(false);
  });
});

describe("school onboarding", () => {
  it("creates an onboarding row with the school and saves wizard progress", async () => {
    const { runtime, world } = await setup();
    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/schools",
      headers: { cookie: world.owner.sessionCookie },
      body: { name: "Fresh School", subdomain: "fresh-school" },
    });
    expect(created.status).toBe(201);
    const schoolId = (created.body as { id: string }).id;
    const rows = await runtime.db.select().from(schema.schoolOnboarding);
    expect(rows.some((row) => row.status === "in_progress" && row.step === "school")).toBe(
      true,
    );

    const initial = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
    });
    expect(initial.status).toBe(200);
    const state = initial.body as Onboarding;
    expect(state).toMatchObject({
      status: "in_progress",
      step: "school",
      draft: {},
      checklistHidden: false,
      resumePromptHidden: false,
      // A hosted school waits for its first checkout, where the trial starts.
      billing: { required: true, entitled: false, paid: false, trialEndsAt: null },
    });
    expect(state.checklist.map((item) => item.key)).toEqual([
      "pay", "mail", "legal", "home", "domain", "ai", "learners", "welcome", "course", "team",
    ]);
    expect(done(state, "course")).toBe(false);
    expect(done(state, "learners")).toBe(false);
    expect(done(state, "team")).toBe(false);
    // The legal pages start with starter text but stay to do until published.
    expect(done(state, "legal")).toBe(false);
    const [school] = await runtime.db
      .select({ id: schema.schools.id })
      .from(schema.schools)
      .where(eq(schema.schools.publicId, schoolId));
    const legalPages = await runtime.db
      .select({ publicId: schema.websitePages.publicId, slug: schema.websitePages.slug })
      .from(schema.websitePages)
      .where(eq(schema.websitePages.schoolId, school!.id));
    for (const slug of ["terms", "privacy"]) {
      const page = legalPages.find((row) => row.slug === slug)!;
      const published = await dispatch(runtime, {
        method: "POST",
        path: `/v1/school/website/pages/${page.publicId}/publish`,
        headers: owner(world, schoolId),
      });
      expect(published.status).toBe(200);
    }
    const afterLegal = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
    });
    expect(done(afterLegal.body as Onboarding, "legal")).toBe(true);

    await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
      body: { step: "offer", draft: { kind: "course", title: "Intro" } },
    });
    const patched = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
      body: { draft: { price: 10 }, markDone: ["home"], checklistHidden: true },
    });
    expect(patched.status).toBe(200);
    const next = patched.body as Onboarding;
    expect(next.step).toBe("offer");
    expect(next.draft).toEqual({ kind: "course", title: "Intro", price: 10 });
    expect(next.checklistHidden).toBe(true);
    expect(done(next, "home")).toBe(true);
    // Saving other progress leaves the resume prompt as it was.
    expect(next.resumePromptHidden).toBe(false);

    // "Never show again" sticks for the school and setup stays under way.
    const hidden = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
      body: { resumePromptHidden: true },
    });
    expect(hidden.body).toMatchObject({ status: "in_progress", resumePromptHidden: true });
    const reread = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
    });
    expect(reread.body).toMatchObject({ resumePromptHidden: true, step: "offer" });

    const invalid = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/onboarding",
      headers: owner(world, schoolId),
      body: { step: "nonsense" },
    });
    expect(invalid.status).toBe(400);
    await runtime.close();
  });

  it("computes checklist items from real data", async () => {
    const { runtime, world } = await setup();
    const read = async () =>
      (
        await dispatch(runtime, {
          method: "GET",
          path: "/v1/school/onboarding",
          headers: owner(world),
        })
      ).body as Onboarding;
    const before = await read();
    expect(done(before, "domain")).toBe(false);

    const [school] = await runtime.db
      .select()
      .from(schema.schools)
      .where(eq(schema.schools.publicId, world.schoolA.publicId));
    await runtime.db.insert(schema.schoolHosts).values({
      id: crypto.randomUUID(),
      schoolId: school!.id,
      hostname: "learn.example.org",
      kind: "custom",
      verificationStatus: "verified",
      verifiedAt: new Date(),
      isPrimary: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const after = await read();
    expect(done(after, "domain")).toBe(true);
    await runtime.close();
  });

  it("ticks the homepage once it is published with changes, and the welcome email once it is sending", async () => {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY = process.env.AUTH_SECRET;
    process.env.SENDLIT_SERVER = "http://127.0.0.1:4101";
    process.env.SENDLIT_ORGANIZATION_API_KEY = "sl_mock_admin_key";
    const originalFetch = globalThis.fetch;
    const { runtime, world } = await setup();
    try {
      await runtime.db.insert(schema.schoolIntegrations).values({
        id: crypto.randomUUID(),
        schoolId: world.schoolA.id,
        provider: "sendlit",
        server: "http://127.0.0.1:4101",
        externalId: world.schoolA.publicId,
        remoteTeamId: "team_school_a",
        encryptedTeamKey: encryptIntegrationSecret("sl_mock_team_key"),
        status: "ready",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      let status = "draft";
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        Response.json(
          String(input).includes("/sequences")
            ? {
                items: [
                  sendLitSequence({
                    status,
                    triggerType: "subscriber:added",
                    emailsOrder: ["em_1"],
                    emails: [sendLitEmail({ published: true })],
                  }),
                ],
                total: 1,
              }
            : {},
        )) as typeof fetch;
      const createdAt = new Date("2026-03-01T00:00:00.000Z");
      await runtime.db
        .insert(schema.websitePages)
        .values({
          id: crypto.randomUUID(),
          publicId: "page_home",
          schoolId: world.schoolA.id,
          name: "Home",
          slug: "",
          publishedAt: createdAt,
          createdAt,
          updatedAt: createdAt,
        })
        .onConflictDoNothing();
      const read = async () =>
        (
          await dispatch(runtime, {
            method: "GET",
            path: "/v1/school/onboarding",
            headers: owner(world),
          })
        ).body as Onboarding;
      const before = await read();
      expect(done(before, "home")).toBe(false);
      expect(done(before, "welcome")).toBe(false);

      status = "active";
      await runtime.db
        .update(schema.websitePages)
        .set({ publishedAt: new Date("2026-03-02T00:00:00.000Z") })
        .where(eq(schema.websitePages.slug, ""));
      const after = await read();
      expect(done(after, "home")).toBe(true);
      expect(done(after, "welcome")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      await runtime.close();
    }
  });

  it("is owner and session only, and unavailable billing is entitled in OSS", async () => {
    const { runtime, world } = await setup("oss");
    const viaToken = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/onboarding",
      headers: {
        authorization: `Bearer ${world.owner.oauthToken}`,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(viaToken.status).toBe(403);
    const state = (
      await dispatch(runtime, {
        method: "GET",
        path: "/v1/school/onboarding",
        headers: owner(world),
      })
    ).body as Onboarding;
    expect(state.billing).toEqual({ required: false, entitled: true, paid: true, trialEndsAt: null });
    const checkout = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/checkout",
      headers: owner(world),
      body: { plan: "pro", interval: "month", catalogRevision: 1 },
    });
    expect(checkout.status).toBe(400);
    await runtime.close();
  });
});

describe("school billing checkout", () => {
  it("starts checkout for an existing school, returning to the setup page", async () => {
    const { runtime, world } = await setup();
    const catalog = (
      await dispatch(runtime, {
        method: "GET",
        path: "/v1/billing/catalog",
        headers: { cookie: world.owner.sessionCookie },
      })
    ).body as { catalogRevision: number };
    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/schools",
      headers: { cookie: world.owner.sessionCookie },
      body: { name: "Paid School", subdomain: "paid-school" },
    });
    const schoolId = (created.body as { id: string }).id;
    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/checkout",
      headers: owner(world, schoolId),
      body: { plan: "pro", interval: "month", catalogRevision: catalog.catalogRevision },
    });
    expect(response.status).toBe(200);
    expect((response.body as { checkoutUrl: string }).checkoutUrl).toMatch(/^https?:\/\//);

    const stale = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/checkout",
      headers: owner(world, schoolId),
      body: { plan: "pro", interval: "year", catalogRevision: 9999 },
    });
    expect(stale.status).toBe(409);
    await runtime.close();
  });
});

describe("school subdomain availability", () => {
  it("reports invalid, taken (with free suggestions) and available addresses", async () => {
    const { runtime, world } = await setup();
    const check = async (subdomain: string) =>
      (
        await dispatch(runtime, {
          method: "GET",
          path: `/v1/schools/subdomain-availability?subdomain=${encodeURIComponent(subdomain)}`,
          headers: { cookie: world.owner.sessionCookie },
        })
      ).body as {
        subdomain: string;
        available: boolean;
        reason: string | null;
        suggestions: string[];
      };
    expect(await check("ab")).toMatchObject({ available: false, reason: "invalid" });
    expect(await check("Bad_Name")).toMatchObject({ available: false, reason: "invalid" });
    expect(await check("fresh-address")).toEqual({
      subdomain: "fresh-address",
      available: true,
      reason: null,
      suggestions: [],
    });

    const [school] = await runtime.db.select().from(schema.schools).limit(1);
    const taken = await check(school!.subdomain);
    expect(taken.available).toBe(false);
    expect(taken.reason).toBe("taken");
    expect(taken.suggestions).toHaveLength(3);
    expect(taken.suggestions[0]).toBe(`${school!.subdomain}-studio`);
    const anonymous = await dispatch(runtime, {
      method: "GET",
      path: "/v1/schools/subdomain-availability?subdomain=abc",
      headers: {},
    });
    expect(anonymous.status).toBe(401);
    await runtime.close();
  });
});

describe("AI connections", () => {
  it("lists and disconnects the signed-in user's OAuth connections", async () => {
    const { runtime, world } = await setup();
    const clientId = "https://assistant.example.com/client.json";
    await runtime.db.insert(schema.oauthClient).values({
      id: "client-row-1",
      clientId,
      redirectUris: ["https://assistant.example.com/callback"],
      name: null,
    });
    const at = new Date("2026-02-01T00:00:00.000Z");
    const [seeded] = await runtime.db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, world.owner.email));
    const userId = seeded!.id;
    await runtime.db.insert(schema.oauthConsent).values({
      id: "consent-1",
      clientId,
      userId,
      scopes: ["openid"],
      createdAt: at,
      updatedAt: at,
    });
    await runtime.db.insert(schema.oauthAccessToken).values({
      id: "at-1",
      token: "tok-1",
      clientId,
      userId,
      scopes: ["openid"],
      createdAt: new Date("2026-02-10T00:00:00.000Z"),
    });

    const listed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/ai-connections",
      headers: { cookie: world.owner.sessionCookie },
    });
    expect(listed.status).toBe(200);
    const body = listed.body as {
      mcpUrl: string;
      items: Array<{ id: string; name: string; connectedAt: string; lastUsedAt: string | null }>;
    };
    expect(body.mcpUrl).toBe(runtime.auth.mcpResource);
    const item = body.items.find((entry) => entry.id === clientId);
    expect(item).toEqual({
      id: clientId,
      name: "assistant.example.com",
      connectedAt: at.toISOString(),
      lastUsedAt: "2026-02-10T00:00:00.000Z",
    });

    const state = (
      await dispatch(runtime, {
        method: "GET",
        path: "/v1/school/onboarding",
        headers: owner(world),
      })
    ).body as Onboarding;
    expect(done(state, "ai")).toBe(true);

    const removed = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/ai-connections/${encodeURIComponent(clientId)}`,
      headers: { cookie: world.owner.sessionCookie },
    });
    expect(removed.status).toBe(204);
    expect(await runtime.db.select().from(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.clientId, clientId))).toHaveLength(0);
    const again = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/ai-connections/${encodeURIComponent(clientId)}`,
      headers: { cookie: world.owner.sessionCookie },
    });
    expect(again.status).toBe(404);
    await runtime.close();
  });
});

describe("reserved subdomains (S19)", () => {
  it("read as taken, with suggestions, and can't be created even internally", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const checked = await checkSchoolSubdomain(runtime.db, "billing", "someone", new Date());
      expect(checked).toMatchObject({ available: false, reason: "taken" });
      expect(checked.suggestions.length).toBeGreaterThan(0);
      const created = await createSchool(
        runtime.db,
        {
          name: "Billing",
          subdomain: "billing",
          locale: "en",
          currency: "USD",
          principalId: world.owner.id,
          requestId: "req_reserved",
        },
        clock,
      );
      expect(created.ok).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});

describe("the AI assistant step (#1087)", () => {
  it("isn't done for an API key nothing has used yet, and is once it's used", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const aiDone = async () =>
        done(
          (
            await dispatch(runtime, {
              method: "GET",
              path: "/v1/school/onboarding",
              headers: owner(world),
            })
          ).body as Onboarding,
          "ai",
        );
      // No assistant has signed in; the seeded API key has never been used.
      await runtime.db.delete(schema.oauthConsent);
      expect(await aiDone()).toBe(false);
      const called = await dispatch(runtime, {
        method: "GET",
        path: "/v1/products",
        headers: { "x-api-key": world.apiKeyA.raw },
      });
      expect(called.status).toBe(200);
      expect(await aiDone()).toBe(true);
    } finally {
      await runtime.close();
    }
  });
});

describe("the Connect payments step (#1164)", () => {
  it("ticks Connect payments only once the selected provider has its secret key (#1164)", async () => {
    process.env.AUTH_SECRET ??= "onboarding-test-auth-secret";
    const { runtime, world } = await setup();
    try {
      const payDone = async () =>
        done(
          (
            await dispatch(runtime, {
              method: "GET",
              path: "/v1/school/onboarding",
              headers: owner(world),
            })
          ).body as Onboarding,
          "pay",
        );
      const store = (settings: unknown) =>
        runtime.db
          .update(schema.schools)
          .set({ paymentSettingsEncrypted: encryptIntegrationSecret(JSON.stringify(settings)) })
          .where(eq(schema.schools.id, world.schoolA.id));

      expect(await payDone()).toBe(false);
      // Stripe picked with only the publishable key: checkout can't charge.
      await store({ provider: "stripe", stripe: { publishableKey: "pk_test_1" } });
      expect(await payDone()).toBe(false);
      await store({
        provider: "stripe",
        stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" },
      });
      expect(await payDone()).toBe(true);
      await store({ provider: "razorpay", razorpay: { keyId: "rzp_test_1" } });
      expect(await payDone()).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});
