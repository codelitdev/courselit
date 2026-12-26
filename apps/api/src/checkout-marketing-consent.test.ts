import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { ActivityType, recordActivity } from "./activities.js";
import { CLIENT_IP_HEADER } from "./auth/api-key-throttle.js";
import {
  isNewSubscription,
  queueSendLitContactSync,
  recordCheckoutMarketingConsent,
} from "./contacts.js";
import * as schema from "./db/schema/index.js";
import { MarketingConsentSource } from "./marketing-consent.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const WORDING = "Email me about other courses from School A";

async function checkoutWorld() {
  const clock = freezeRuntimeClock(new Date("2026-03-05T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: adminHeaders,
    body: { title: "Consent course" },
  });
  const productId = (product.body as { id: string }).id;
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: { name: "Free access", kind: "free", amountMinor: 0 },
  });
  const planId = (plan.body as { id: string }).id;
  await ensureLiveLesson(runtime, productId);
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: adminHeaders,
    body: { status: "published" },
  });

  const signedUp = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: {},
    body: {
      schoolId: world.schoolA.publicId,
      email: "buyer@example.com",
      password: "learner-password-1",
      name: "Buyer",
    },
  });
  const cookie = (signedUp.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!;
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        eq(schema.schoolAccounts.email, "buyer@example.com"),
      ),
    );

  /** Opens a checkout session and starts it as the learner. */
  const checkout = async (body: Record<string, unknown>, sessionId?: string) => {
    let id = sessionId;
    if (!id) {
      const created = await dispatch(runtime, {
        method: "POST",
        path: `/v1/public/${world.schoolA.publicId}/checkout-sessions`,
        headers: { host: "courselit-api:4000" },
        body: { productId, planId },
      });
      id = (created.body as { id: string }).id;
    }
    return dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${id}/checkout`,
      headers: {
        cookie,
        "x-school-id": world.schoolA.publicId,
        [CLIENT_IP_HEADER]: "203.0.113.9",
        "user-agent": "Mozilla/5.0 Checkout",
      },
      body: { returnUrl: "http://school-a.localhost:3001/checkout", ...body },
    });
  };

  /** Changes how the school shows the checkout marketing box. */
  const setBox = (checkoutMarketingBox: string) =>
    dispatch(runtime, {
      method: "PATCH",
      path: `/v1/schools/${world.schoolA.publicId}`,
      headers: adminHeaders,
      body: { checkoutMarketingBox },
    });

  /** Enrolls the learner in the product without a checkout. */
  const enroll = (body: Record<string, unknown>) =>
    dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/memberships",
      headers: {
        cookie,
        "x-school-id": world.schoolA.publicId,
        [CLIENT_IP_HEADER]: "203.0.113.9",
        "user-agent": "Mozilla/5.0 Checkout",
      },
      body: { productId, ...body },
    });

  /** The pending contact sync for the buyer, which carries any subscription
   * change and its consent to the mailing service. */
  const pendingSync = async () => {
    const jobs = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id),
          eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
          eq(schema.integrationOutboxJobs.status, "pending"),
        ),
      );
    return jobs
      .map((job) => job.payload as Record<string, unknown>)
      .filter((payload) => payload.schoolAccountId === account!.id);
  };

  return {
    runtime,
    clock,
    world,
    account: account!,
    checkout,
    enroll,
    setBox,
    pendingSync,
  };
}

describe.serial("marketing consent at checkout", () => {
  it("subscribes a learner who ticks the box, with the consent they gave", async () => {
    const { runtime, checkout, pendingSync } = await checkoutWorld();
    const started = await checkout({ marketingConsent: true, consentWording: WORDING });
    expect(started.status).toBe(201);

    const [sync] = await pendingSync();
    expect(sync).toMatchObject({
      subscribed: true,
      ensureSubscribed: true,
      reason: "checkout.marketing_consent",
      consent: {
        source: MarketingConsentSource.CHECKOUT_CUSTOMER,
        actor: "contact",
        wording: WORDING,
        ipAddress: "203.0.113.9",
        userAgent: "Mozilla/5.0 Checkout",
      },
    });
    await runtime.close();
  });

  it("changes nothing when the box is left unticked", async () => {
    const { runtime, checkout, pendingSync } = await checkoutWorld();
    const unticked = await checkout({ marketingConsent: false });
    expect(unticked.status).toBe(201);
    // An older client that doesn't send the field at all.
    const {
      runtime: other,
      checkout: checkoutOther,
      pendingSync: otherSync,
    } = await checkoutWorld();
    expect((await checkoutOther({})).status).toBe(201);
    for (const sync of await otherSync()) {
      expect(sync.subscribed).toBeUndefined();
      expect(sync.consent).toBeUndefined();
    }
    await other.close();
    for (const sync of await pendingSync()) {
      expect(sync.subscribed).toBeUndefined();
      expect(sync.consent).toBeUndefined();
    }
    await runtime.close();
  });

  it("never unsubscribes a learner who opted in before", async () => {
    const { runtime, clock, world, account, checkout, pendingSync } =
      await checkoutWorld();
    await queueSendLitContactSync(runtime.db, {
      schoolId: world.schoolA.id,
      schoolAccountId: account.id,
      subscribed: true,
      consent: { source: MarketingConsentSource.LEARNER_PROFILE, actor: "contact" },
      clock,
    });
    const started = await checkout({ marketingConsent: false });
    expect(started.status).toBe(201);

    const [sync] = await pendingSync();
    expect(sync).toMatchObject({
      subscribed: true,
      consent: { source: MarketingConsentSource.LEARNER_PROFILE },
    });
    await runtime.close();
  });

  it("subscribes straight away even when newsletter signups need double opt-in", async () => {
    // Signing in already proved the learner owns the address, as with the
    // email updates switch on their profile.
    const { runtime, world, checkout, pendingSync } = await checkoutWorld();
    await runtime.db
      .update(schema.schoolIntegrations)
      .set({ newsletterDoubleOptIn: true, newsletterFormId: "form_doi" })
      .where(
        and(
          eq(schema.schoolIntegrations.schoolId, world.schoolA.id),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );
    const started = await checkout({ marketingConsent: true, consentWording: WORDING });
    expect(started.status).toBe(201);
    const [sync] = await pendingSync();
    expect(sync).toMatchObject({
      subscribed: true,
      consent: { source: MarketingConsentSource.CHECKOUT_CUSTOMER, wording: WORDING },
    });
    await runtime.close();
  });

  it("subscribes a learner who enrolls in a free product with the box ticked", async () => {
    const { runtime, enroll, pendingSync } = await checkoutWorld();
    const enrolled = await enroll({ marketingConsent: true, consentWording: WORDING });
    expect(enrolled.status).toBe(201);
    const [sync] = await pendingSync();
    expect(sync).toMatchObject({
      subscribed: true,
      reason: "checkout.marketing_consent",
      consent: {
        source: MarketingConsentSource.CHECKOUT_CUSTOMER,
        wording: WORDING,
        ipAddress: "203.0.113.9",
      },
    });
    await runtime.close();
  });

  it("changes nothing when a learner enrolls with the box unticked", async () => {
    const { runtime, enroll, pendingSync } = await checkoutWorld();
    const enrolled = await enroll({ marketingConsent: false });
    expect(enrolled.status).toBe(201);
    for (const sync of await pendingSync()) {
      expect(sync.subscribed).toBeUndefined();
    }
    const bare = await enroll({});
    expect(bare.status).toBe(201);
    expect(await enroll({ productId: "" })).toMatchObject({ status: 400 });
    await runtime.close();
  });

  it("records an explicit opt-in when the school shows the box unticked", async () => {
    const { runtime, checkout, setBox, pendingSync } = await checkoutWorld();
    expect(await setBox("unticked")).toMatchObject({
      status: 200,
      body: { checkoutMarketingBox: "unticked" },
    });
    const started = await checkout({ marketingConsent: true, consentWording: WORDING });
    expect(started.status).toBe(201);
    const [sync] = await pendingSync();
    expect(sync).toMatchObject({
      subscribed: true,
      consent: { source: MarketingConsentSource.CHECKOUT, wording: WORDING },
    });
    await runtime.close();
  });

  it("subscribes nobody while the school hides the box", async () => {
    const { runtime, checkout, enroll, setBox, pendingSync } = await checkoutWorld();
    expect((await setBox("hidden")).status).toBe(200);
    expect(
      (await checkout({ marketingConsent: true, consentWording: WORDING })).status,
    ).toBe(201);
    expect(
      (await enroll({ marketingConsent: true, consentWording: WORDING })).status,
    ).toBe(201);
    for (const sync of await pendingSync()) {
      expect(sync.subscribed).toBeUndefined();
    }
    await runtime.close();
  });

  it("tells the storefront how to show the box and rejects unknown values", async () => {
    const { runtime, world, setBox } = await checkoutWorld();
    const publicSettings = () =>
      dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/site/settings`,
        headers: {},
      });
    expect(await publicSettings()).toMatchObject({
      status: 200,
      body: { checkoutMarketingBox: "ticked" },
    });
    expect((await setBox("sometimes")).status).toBe(400);
    expect((await setBox("hidden")).status).toBe(200);
    expect(await publicSettings()).toMatchObject({
      body: { checkoutMarketingBox: "hidden" },
    });
    await runtime.close();
  });

  it("records nothing when the checkout can't start", async () => {
    const { runtime, checkout, pendingSync } = await checkoutWorld();
    const started = await checkout(
      { marketingConsent: true, consentWording: WORDING },
      "cks_missing",
    );
    expect(started.status).toBeGreaterThanOrEqual(400);
    for (const sync of await pendingSync()) {
      expect(sync.subscribed).toBeUndefined();
    }
    await runtime.close();
  });

  it("rejects wording longer than the consent history keeps", async () => {
    const { runtime, checkout } = await checkoutWorld();
    const started = await checkout({
      marketingConsent: true,
      consentWording: "a".repeat(2_001),
    });
    expect(started.status).toBe(400);
    await runtime.close();
  });

  it("only queues a change for a ticked box", async () => {
    const { runtime, clock, world, account } = await checkoutWorld();
    const consent = {
      source: MarketingConsentSource.CHECKOUT_CUSTOMER,
      actor: "contact" as const,
    };
    const input = {
      schoolId: world.schoolA.id,
      schoolAccountId: account.id,
      consent,
      clock,
    };
    expect(
      await recordCheckoutMarketingConsent(runtime.db, {
        ...input,
        marketingConsent: false,
      }),
    ).toEqual({ queued: false });
    expect(await recordCheckoutMarketingConsent(runtime.db, input)).toEqual({
      queued: false,
    });
    expect(
      await recordCheckoutMarketingConsent(runtime.db, {
        ...input,
        marketingConsent: true,
      }),
    ).toEqual({ queued: true });
    await runtime.close();
  });

  it("counts a buyer who opts in as a subscriber once (#1113)", async () => {
    const { runtime, clock, world, account } = await checkoutWorld();
    const input = {
      schoolId: world.schoolA.id,
      schoolAccountId: account.id,
      consent: {
        source: MarketingConsentSource.CHECKOUT_CUSTOMER,
        actor: "contact" as const,
      },
      clock,
      marketingConsent: true,
    };
    const subscriptions = async () =>
      (
        await runtime.db
          .select({ type: schema.activities.type })
          .from(schema.activities)
          .where(
            and(
              eq(schema.activities.schoolId, world.schoolA.id),
              eq(schema.activities.type, ActivityType.NEWSLETTER_SUBSCRIBED),
            ),
          )
      ).length;
    const before = await subscriptions();
    await recordCheckoutMarketingConsent(runtime.db, {
      ...input,
      marketingConsent: false,
    });
    expect(await subscriptions()).toBe(before);
    await recordCheckoutMarketingConsent(runtime.db, input);
    expect(await subscriptions()).toBe(before + 1);
    // Opting in again while subscribed isn't a new subscriber.
    await recordCheckoutMarketingConsent(runtime.db, input);
    expect(await subscriptions()).toBe(before + 1);
    // After unsubscribing, opting in again is.
    const [row] = await runtime.db
      .select({ publicId: schema.schoolAccounts.publicId })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, account.id));
    const later = freezeRuntimeClock(new Date(clock.now().getTime() + 60_000));
    await recordActivity(
      runtime.db,
      {
        schoolId: world.schoolA.id,
        actorId: row!.publicId,
        type: ActivityType.NEWSLETTER_UNSUBSCRIBED,
        entityId: row!.publicId,
      },
      later,
    );
    await recordCheckoutMarketingConsent(runtime.db, {
      ...input,
      clock: freezeRuntimeClock(new Date(clock.now().getTime() + 120_000)),
    });
    expect(await subscriptions()).toBe(before + 2);
    await runtime.close();
  });

  it("treats a subscription as new unless the contact's last change was subscribing", () => {
    expect(isNewSubscription(null)).toBe(true);
    expect(isNewSubscription(ActivityType.NEWSLETTER_UNSUBSCRIBED)).toBe(true);
    expect(isNewSubscription(ActivityType.NEWSLETTER_SUBSCRIBED)).toBe(false);
  });
});
