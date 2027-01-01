import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MARKETING_PREFERENCE_WORDING } from "@courselit/api-contract";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import {
  MARKETING_CHANGES_PER_HOUR,
  marketingContactName,
  marketingFields,
  platformMarketingKey,
  syncPlatformMarketing,
  warnReusedMarketingKey,
} from "./platform-marketing.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { jsonResponse, sendLitContact } from "./sendlit-test-support.js";

const KEY_ENV = "SENDLIT_PLATFORM_MARKETING_TEAM_API_KEY";
const KEY = "sl_team_marketing";
const START = new Date("2026-03-01T00:00:00.000Z");
const PAID_PRO = { kind: "paid", plan: "pro", status: "active" };
const PAID_BUSINESS = { kind: "paid", plan: "business", status: "active" };
const TRIAL = { kind: "trial", plan: "pro", source: "checkout", endsAt: null };
const EXPIRED = { kind: "none", reason: "expired" };

describe("marketingFields", () => {
  it("maps a school's plan to a billing status", () => {
    const of = (plan: unknown) => marketingFields([plan]);
    expect(of(PAID_PRO)).toEqual({ billing_status: "paying", plan: "pro" });
    expect(of(TRIAL)).toEqual({ billing_status: "trialing", plan: "pro" });
    // Cached before trials had a plan.
    expect(of({ kind: "trial" })).toEqual({
      billing_status: "trialing",
      plan: "business",
    });
    expect(of(EXPIRED)).toEqual({ billing_status: "cancelled", plan: "none" });
    for (const plan of [
      null,
      { kind: "oss" },
      { kind: "none", reason: "pending_checkout" },
      { kind: "none", reason: "imported" },
    ]) {
      expect(of(plan)).toEqual({ billing_status: "none", plan: "none" });
    }
  });

  it("counts the best of several schools, then the higher plan", () => {
    expect(marketingFields([EXPIRED, TRIAL, PAID_PRO, null]).billing_status).toBe(
      "paying",
    );
    expect(marketingFields([null, EXPIRED, TRIAL]).billing_status).toBe("trialing");
    expect(marketingFields([null, EXPIRED]).billing_status).toBe("cancelled");
    expect(marketingFields([PAID_PRO, PAID_BUSINESS]).plan).toBe("business");
    expect(marketingFields([PAID_PRO, { ...TRIAL, plan: "business" }])).toEqual({
      billing_status: "paying",
      plan: "pro",
    });
  });

  it("is none without a school, but stays cancelled", () => {
    expect(marketingFields([])).toEqual({ billing_status: "none", plan: "none" });
    expect(marketingFields([], "paying").billing_status).toBe("none");
    expect(marketingFields([], "cancelled").billing_status).toBe("cancelled");
  });
});

describe("platformMarketingKey", () => {
  it("is off without a key and on self-hosted servers", () => {
    expect(platformMarketingKey("cloud", {})).toBeNull();
    expect(platformMarketingKey("oss", { [KEY_ENV]: KEY })).toBeNull();
    expect(platformMarketingKey("cloud", { [KEY_ENV]: ` ${KEY} ` })).toBe(KEY);
  });

  it("is off, with an error logged, when the key also sends system mail", () => {
    for (const name of [
      "SENDLIT_PLATFORM_TEAM_API_KEY",
      "SENDLIT_PLATFORM_STAFF_TEAM_API_KEY",
      "SENDLIT_PLATFORM_SIGN_IN_TEAM_API_KEY",
      "SENDLIT_PLATFORM_TRANSACTIONAL_TEAM_API_KEY",
      "SENDLIT_PLATFORM_NOTIFICATIONS_TEAM_API_KEY",
    ]) {
      const env = { [KEY_ENV]: KEY, [name]: KEY };
      expect(platformMarketingKey("cloud", env)).toBeNull();
      const logged: unknown[] = [];
      warnReusedMarketingKey({ error: (...args: unknown[]) => logged.push(args) }, env);
      expect(logged).toHaveLength(1);
      expect(JSON.stringify(logged)).not.toContain(KEY);
    }
  });
});

it("cleans the contact's name", () => {
  expect(marketingContactName("  Maya\r\nBcc: x\u2028y ")).toBe("Maya Bcc: x y");
  expect(marketingContactName("a".repeat(200))).toHaveLength(100);
});

describe("the preference and its upkeep", () => {
  const originalFetch = globalThis.fetch;
  const names = [KEY_ENV, "SENDLIT_PLATFORM_TEAM_API_KEY"];
  const originalEnv = names.map((name) => [name, process.env[name]] as const);
  let runtime: Awaited<ReturnType<typeof createPgliteRuntime>>;
  let world: Awaited<ReturnType<typeof seedWorld>>;
  let requests: Array<{ method: string; path: string; body: Record<string, unknown> }>;
  let contact: ReturnType<typeof sendLitContact> | null;
  let blocked: boolean;
  let failWith: number | null;

  beforeEach(async () => {
    const clock = freezeRuntimeClock(START);
    runtime = await createPgliteRuntime({ clock });
    runtime.sendLit = { server: "http://sendlit.test", provisioningApiKey: null };
    world = await seedWorld(runtime, clock);
    process.env[KEY_ENV] = KEY;
    delete process.env.SENDLIT_PLATFORM_TEAM_API_KEY;
    requests = [];
    contact = null;
    blocked = false;
    failWith = null;
    // A mailing team with the real one's rules: creating returns an existing
    // contact unchanged, and an update replaces every custom field.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const text = await request.text();
      const body = text ? JSON.parse(text) : {};
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        body,
      });
      if (failWith) return jsonResponse({ error: "failed" }, failWith);
      const { consent: _, ...changes } = body;
      if (request.method === "POST") {
        contact ??= sendLitContact({ ...changes, subscribed: !blocked });
      } else if (!contact) {
        return jsonResponse({ error: "Contact not found" }, 404);
      } else if (request.method !== "GET") {
        contact = { ...contact, ...changes, ...(blocked ? { subscribed: false } : {}) };
      }
      return jsonResponse(contact);
    }) as typeof fetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    for (const [name, value] of originalEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await runtime.close();
  });

  const session = () => ({ cookie: world.owner.sessionCookie });
  const read = async (headers: Record<string, string> = session()) =>
    dispatch(runtime, { method: "GET", path: "/v1/marketing-preference", headers });
  const answer = async (
    subscribed: unknown,
    headers: Record<string, string> = session(),
  ) =>
    dispatch(runtime, {
      method: "PUT",
      path: "/v1/marketing-preference",
      headers,
      body: { subscribed },
    });
  const row = async () =>
    (await runtime.db.select().from(schema.platformMarketingContacts))[0];
  const setPlan = (lastPlan: unknown) =>
    runtime.db.update(schema.schools).set({ lastPlan });
  const sync = () =>
    syncPlatformMarketing({
      db: runtime.db,
      clock: runtime.clock,
      billingMode: runtime.billingMode,
      config: runtime.sendLit,
    });

  it("creates the contact with the consent and billing status on yes", async () => {
    await setPlan(TRIAL);
    expect((await read()).body).toEqual({
      available: true,
      answered: false,
      subscribed: false,
    });
    const saved = await answer(true);
    expect(saved).toMatchObject({
      status: 200,
      body: { available: true, answered: true, subscribed: true },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      body: {
        email: world.owner.email,
        customFields: { billing_status: "trialing", plan: "pro" },
        consent: { wording: MARKETING_PREFERENCE_WORDING, actor: "contact" },
      },
    });
    expect(await row()).toMatchObject({
      userId: world.owner.id,
      subscribed: true,
      sendlitContactId: "c_1",
      billingStatus: "trialing",
      plan: "pro",
    });
  });

  it("sends nothing on a no, and doesn't ask again", async () => {
    expect((await answer(false)).status).toBe(200);
    expect((await read()).body).toEqual({
      available: true,
      answered: true,
      subscribed: false,
    });
    expect(requests).toEqual([]);
  });

  it("unsubscribes and resubscribes the same contact", async () => {
    await answer(true);
    await answer(false);
    expect(contact).toMatchObject({ subscribed: false });
    expect((await read()).body).toMatchObject({ answered: true, subscribed: false });
    await answer(true);
    expect(contact).toMatchObject({ subscribed: true });
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);
    expect(requests.at(-1)?.body).toMatchObject({
      subscribed: true,
      consent: { wording: MARKETING_PREFERENCE_WORDING },
    });
  });

  it("shows an unsubscribe made from an email", async () => {
    await answer(true);
    contact = sendLitContact({ subscribed: false });
    expect((await read()).body).toMatchObject({ answered: true, subscribed: false });
  });

  it("reports an address that stays blocked as not subscribed", async () => {
    blocked = true;
    expect((await answer(true)).body).toMatchObject({
      answered: true,
      subscribed: false,
    });
    expect(await row()).toMatchObject({ subscribed: false });
  });

  it("saves no answer when the mailing service fails", async () => {
    failWith = 503;
    expect(await answer(true)).toMatchObject({
      status: 409,
      body: { details: { reason: "mail_unavailable" } },
    });
    expect(await row()).toBeUndefined();
  });

  it("logs every answer it couldn't save, without the email", async () => {
    const logged: unknown[][] = [];
    const log = (...args: unknown[]) => logged.push(args);
    runtime.observability = {
      logger: { warn: log, error: log },
    } as unknown as typeof runtime.observability;
    const message = "could not save a news subscription";
    const user_id = world.owner.id;

    failWith = 503;
    await answer(true);
    expect(logged.splice(0)).toEqual([
      [expect.objectContaining({ user_id, status: 503 }), message],
    ]);
    failWith = null;
    // The failed try counts towards the limit.
    for (let n = 1; n < MARKETING_CHANGES_PER_HOUR; n += 1) await answer(false);
    expect(logged).toEqual([]);
    await answer(false);
    expect(logged.splice(0)).toEqual([[{ user_id, reason: "too_many_changes" }, message]]);
    delete process.env[KEY_ENV];
    await answer(true);
    expect(logged).toEqual([[{ user_id, reason: "marketing_not_available" }, message]]);
    expect(JSON.stringify(logged)).not.toContain(world.owner.email);
  });

  it("is off, and refuses changes, without a team of its own or in oss mode", async () => {
    const expectOff = async () => {
      expect((await read()).body).toEqual({
        available: false,
        answered: false,
        subscribed: false,
      });
      expect(await answer(true)).toMatchObject({
        status: 409,
        body: { details: { reason: "marketing_not_available" } },
      });
      expect(await sync()).toEqual({ updated: 0 });
    };
    process.env.SENDLIT_PLATFORM_TEAM_API_KEY = KEY;
    await expectOff();
    delete process.env.SENDLIT_PLATFORM_TEAM_API_KEY;
    runtime.billingMode = "oss";
    await expectOff();
    expect(requests).toEqual([]);
  });

  it("needs a verified email", async () => {
    await runtime.db
      .update(schema.user)
      .set({ emailVerified: false })
      .where(eq(schema.user.id, world.owner.id));
    expect((await read()).body).toMatchObject({ available: false });
    expect((await answer(true)).status).toBe(409);
    expect(requests).toEqual([]);
  });

  it("refuses anything but the person's own browser session", async () => {
    for (const headers of [
      {},
      { authorization: `Bearer ${world.apiKeyA.raw}` },
      { "x-api-key": world.apiKeyA.raw },
      { authorization: `Bearer ${world.owner.oauthToken}` },
    ] as Record<string, string>[]) {
      expect([401, 403]).toContain((await answer(true, headers)).status);
      expect([401, 403]).toContain((await read(headers)).status);
    }
    expect(requests).toEqual([]);
    expect(await row()).toBeUndefined();
  });

  it("takes only the answer", async () => {
    expect((await answer("yes")).status).toBe(400);
    const extra = await dispatch(runtime, {
      method: "PUT",
      path: "/v1/marketing-preference",
      headers: session(),
      body: { subscribed: true, userId: world.member.id, email: "x@example.com" },
    });
    expect(extra.status).toBe(400);
    expect(requests).toEqual([]);
  });

  it("limits changes per account", async () => {
    for (let n = 0; n < MARKETING_CHANGES_PER_HOUR; n += 1) {
      expect((await answer(false)).status).toBe(200);
    }
    const limited = await answer(false);
    expect(limited.status).toBe(429);
    expect(limited.headers).toMatchObject({ "Retry-After": "3600" });
    expect((await answer(false, { cookie: world.member.sessionCookie })).status).toBe(
      200,
    );
  });

  it("updates only people whose billing status changed, keeping other fields", async () => {
    await setPlan(TRIAL);
    await answer(true);
    contact = {
      ...contact!,
      customFields: { ...contact!.customFields, city: "Indore" },
    };
    requests = [];
    expect(await sync()).toEqual({ updated: 0 });
    expect(requests).toEqual([]);

    await setPlan(PAID_BUSINESS);
    expect(await sync()).toEqual({ updated: 1 });
    expect(contact?.customFields).toEqual({
      city: "Indore",
      billing_status: "paying",
      plan: "business",
    });
    expect(requests.at(-1)?.body).not.toHaveProperty("subscribed");
    expect(await sync()).toEqual({ updated: 0 });
  });

  it("never undoes an unsubscribe", async () => {
    await answer(true);
    contact = { ...contact!, subscribed: false };
    requests = [];
    await setPlan(PAID_PRO);
    expect(await sync()).toEqual({ updated: 0 });
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
    expect(await row()).toMatchObject({ subscribed: false });
  });

  it("tries a failed update again", async () => {
    await answer(true);
    await setPlan(PAID_PRO);
    failWith = 503;
    expect(await sync()).toEqual({ updated: 0 });
    failWith = null;
    expect(await sync()).toEqual({ updated: 1 });
  });

  it("skips people whose login is gone", async () => {
    await answer(true);
    await runtime.db
      .update(schema.platformMarketingContacts)
      .set({ userId: "gone", billingStatus: "trialing" });
    requests = [];
    expect(await sync()).toEqual({ updated: 0 });
    expect(requests).toEqual([]);
  });
});
