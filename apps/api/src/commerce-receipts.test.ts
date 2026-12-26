import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { processNextSystemEmailJob } from "./integration-provisioning.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { enrolmentAlertText, milestoneAlertText } from "./purchase-notifications.js";
import {
  adminSiteUrl,
  renderSchoolEmail,
  type SendSchoolEmailPayload,
} from "./school-emails.js";
import { addLiveDownloadFile } from "./test-download-files.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import type { SystemMailMessage } from "./system-mail.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const RETURN_URL = "http://localhost:3000/checkout/complete";

type Setup = Awaited<ReturnType<typeof setUp>>;

async function setUp(
  options: { kind?: "course" | "download"; mailingTeam?: boolean } = {},
) {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  const world = await seedWorld(runtime, clock);
  if (options.mailingTeam) {
    const now = clock.now();
    await runtime.db.insert(schema.schoolIntegrations).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      provider: "sendlit",
      server: "http://mail.test",
      externalId: world.schoolA.publicId,
      remoteTeamId: "team_a",
      encryptedTeamKey: encryptIntegrationSecret("team_key"),
      status: "ready",
      createdAt: now,
      updatedAt: now,
    });
  }
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: adminHeaders,
    body: {
      kind: options.kind ?? "course",
      title: options.kind === "download" ? "Starter kit" : "Paid course",
      description: "",
    },
  });
  expect(product.status).toBe(201);
  const productId = (product.body as { id: string }).id;
  const freePlan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: { name: "Free access", kind: "free", amountMinor: 0 },
  });
  expect(freePlan.status).toBe(201);
  if (options.kind === "download") {
    await addLiveDownloadFile(runtime.db, clock, productId);
  }
  await ensureLiveLesson(runtime, productId);
  const published = await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: adminHeaders,
    body: { status: "published" },
  });
  expect(published.status).toBe(200);
  const paidPlan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: {
      name: "Lifetime",
      kind: "one_time",
      amountMinor: 2500,
      providerProductId: "pdt_paid",
    },
  });
  expect(paidPlan.status).toBe(201);
  return {
    clock,
    provider,
    runtime,
    world,
    adminHeaders,
    productId,
    freePlanId: (freePlan.body as { id: string }).id,
    paidPlanId: (paidPlan.body as { id: string }).id,
  };
}

async function signUp(runtime: Runtime, world: SeededWorld, email: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: {},
    body: {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name: email.split("@")[0],
    },
  });
  expect(response.status).toBe(201);
  return {
    cookie: (response.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!,
    "x-school-id": world.schoolA.publicId,
  };
}

let idempotency = 0;
function checkout(runtime: Runtime, learner: Record<string, string>, planId: string) {
  idempotency += 1;
  return dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/checkout",
    headers: { ...learner, "idempotency-key": `checkout-${idempotency}` },
    body: { planId, returnUrl: RETURN_URL },
  });
}

function webhook(
  runtime: Runtime,
  eventId: string,
  event: { type: string; data: Record<string, unknown> },
) {
  return dispatch(runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": eventId },
    rawBody: JSON.stringify(event),
  });
}

function paid(checkoutId: string, paymentId: string, amount = 2500) {
  return {
    type: "payment.succeeded",
    data: {
      payment_id: paymentId,
      amount,
      currency: "USD",
      metadata: { courselit_checkout_id: checkoutId },
    },
  };
}

/** Buys the paid plan and confirms the payment, as the provider would. */
async function buy(setup: Setup, learner: Record<string, string>, paymentId: string) {
  const started = await checkout(setup.runtime, learner, setup.paidPlanId);
  expect(started.status).toBe(201);
  const checkoutId = (started.body as { id: string }).id;
  const received = await webhook(
    setup.runtime,
    `evt-${paymentId}`,
    paid(checkoutId, paymentId),
  );
  expect(received.status).toBe(200);
  return checkoutId;
}

async function productMembership(setup: Setup, email: string) {
  const [row] = await setup.runtime.db
    .select({ status: schema.learnerMemberships.status })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.schoolAccounts.email, email),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, setup.productId),
      ),
    );
  return row?.status ?? null;
}

async function emailJobs(runtime: Runtime) {
  const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
  return jobs
    .filter(
      (job) => job.type === "send_school_email" || job.type === "send_system_email",
    )
    .map((job) => ({
      provider: job.provider,
      type: job.type,
      payload: job.payload as SendSchoolEmailPayload,
    }));
}

async function receiptsTo(runtime: Runtime, email: string) {
  return (await emailJobs(runtime)).filter(
    (job) =>
      job.payload.to === email && job.payload.idempotencyKey.startsWith("receipt:"),
  );
}

async function saleNotifications(runtime: Runtime, email: string) {
  return runtime.db
    .select({ title: schema.notifications.title, href: schema.notifications.href })
    .from(schema.notifications)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.notifications.schoolAccountId),
    )
    .where(
      and(
        eq(schema.notifications.type, "new_sale"),
        eq(schema.schoolAccounts.email, email),
      ),
    );
}

/** Marks the school's first sale as celebrated, so a test sees the usual sale
 * alert for its first purchase. */
async function firstSaleCelebrated(setup: Setup) {
  await setup.runtime.db.insert(schema.paymentNotifications).values({
    id: uuidv7(setup.clock),
    schoolId: setup.world.schoolA.id,
    paymentPublicId: `milestone:first_sale:${setup.world.schoolA.id}`,
    createdAt: setup.clock.now(),
  });
}

async function ownerNotifications(setup: Setup, type: string) {
  return setup.runtime.db
    .select({
      title: schema.notifications.title,
      body: schema.notifications.body,
      href: schema.notifications.href,
    })
    .from(schema.notifications)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.notifications.schoolAccountId),
    )
    .where(
      and(
        eq(schema.schoolAccounts.email, setup.world.owner.email),
        eq(schema.notifications.type, type),
      ),
    );
}

async function ownerEmails(setup: Setup, subject: string) {
  return (await emailJobs(setup.runtime)).filter(
    (job) =>
      job.payload.to === setup.world.owner.email && job.payload.subject === subject,
  );
}

describe.serial("commerce: buying again keeps existing access", () => {
  it("refuses paid and free checkouts for a learner who already has access", async () => {
    const setup = await setUp();
    const learner = await signUp(setup.runtime, setup.world, "owner-of-it@example.com");
    await buy(setup, learner, "pay_first");
    expect(await productMembership(setup, "owner-of-it@example.com")).toBe("active");

    for (const planId of [setup.paidPlanId, setup.freePlanId]) {
      const again = await checkout(setup.runtime, learner, planId);
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ details: { reason: "already_member" } });
      expect(await productMembership(setup, "owner-of-it@example.com")).toBe("active");
    }

    // The storefront's checkout-session flow is refused the same way.
    const session = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/public/${setup.world.schoolA.publicId}/checkout-sessions`,
      headers: {},
      body: { productId: setup.productId, planId: setup.paidPlanId },
    });
    expect(session.status).toBe(201);
    const started = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${(session.body as { id: string }).id}/checkout`,
      headers: learner,
      body: { returnUrl: RETURN_URL },
    });
    expect(started.status).toBe(409);
    expect(started.body).toMatchObject({ details: { reason: "already_member" } });
    expect(await productMembership(setup, "owner-of-it@example.com")).toBe("active");
    expect(setup.provider.checkouts).toHaveLength(1);
    await setup.runtime.close();
  });

  it("protects access a creator granted", async () => {
    const setup = await setUp();
    const granted = await dispatch(setup.runtime, {
      method: "POST",
      path: "/v1/memberships",
      headers: setup.adminHeaders,
      body: {
        productId: setup.productId,
        email: "granted@example.com",
        name: "Granted",
      },
    });
    expect(granted.status).toBe(201);
    const learner = await signUp(setup.runtime, setup.world, "granted@example.com");
    const again = await checkout(setup.runtime, learner, setup.paidPlanId);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ details: { reason: "already_member" } });
    expect(await productMembership(setup, "granted@example.com")).toBe("active");
    expect(setup.provider.checkouts).toHaveLength(0);
    await setup.runtime.close();
  });

  it("lets a learner whose access lapsed buy again", async () => {
    const setup = await setUp();
    const learner = await signUp(setup.runtime, setup.world, "lapsed@example.com");
    await buy(setup, learner, "pay_lapsed_first");
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired" })
      .where(eq(schema.learnerMemberships.entityId, setup.productId));
    const again = await checkout(setup.runtime, learner, setup.paidPlanId);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ status: "pending" });
    const renewed = await webhook(
      setup.runtime,
      "evt-lapsed-again",
      paid((again.body as { id: string }).id, "pay_lapsed_again"),
    );
    expect(renewed.status).toBe(200);
    expect(await productMembership(setup, "lapsed@example.com")).toBe("active");
    await setup.runtime.close();
  });
});

describe.serial("commerce: receipts", () => {
  it("queues exactly one receipt per payment through the platform sender", async () => {
    const setup = await setUp();
    const learner = await signUp(setup.runtime, setup.world, "buyer@example.com");
    const checkoutId = await buy(setup, learner, "pay_receipt");

    // The provider redelivers the same event, then reports the payment again
    // under a new event id.
    const duplicate = await webhook(
      setup.runtime,
      "evt-pay_receipt",
      paid(checkoutId, "pay_receipt"),
    );
    expect(duplicate.body).toMatchObject({ duplicate: true });
    const replayed = await webhook(
      setup.runtime,
      "evt-pay_receipt-again",
      paid(checkoutId, "pay_receipt"),
    );
    expect(replayed.status).toBe(200);

    const receipts = await receiptsTo(setup.runtime, "buyer@example.com");
    expect(receipts).toHaveLength(1);
    // No mailing team: the platform sender delivers it instead of dropping it.
    expect(receipts[0]).toMatchObject({
      provider: "system",
      type: "send_system_email",
      payload: { subject: "Your receipt for Paid course | School A", stream: "transactional" },
    });
    const { html, text } = receipts[0]!.payload;
    expect(text).toContain("$25.00");
    expect(text).toContain(checkoutId);
    expect(text).toContain("Lifetime");
    expect(html).toContain(`/dashboard/courses/${setup.productId}`);
    expect(html).toContain("/dashboard/account/purchases");

    // The worker delivers it through the platform's own sender.
    const sent: SystemMailMessage[] = [];
    let processed = true;
    while (processed) {
      processed = await processNextSystemEmailJob(
        setup.runtime.db,
        setup.clock,
        setup.runtime.logger,
        async (message) => {
          sent.push(message);
          return "console";
        },
      );
    }
    expect(sent.filter((message) => message.to === "buyer@example.com")).toEqual([
      expect.objectContaining({ subject: "Your receipt for Paid course | School A" }),
    ]);
    const pending = await setup.runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.provider, "system"),
          eq(schema.integrationOutboxJobs.status, "pending"),
        ),
      );
    expect(pending).toHaveLength(0);
    await setup.runtime.close();
  });

  it("dates the receipt in the school's time zone (#1373)", async () => {
    const setup = await setUp();
    // Midnight UTC on April 1 is still March 31 in New York.
    for (const [timeZone, date] of [
      ["America/New_York", "March 31, 2026"],
      [null, "April 1, 2026"],
    ] as const) {
      await setup.runtime.db.update(schema.schools).set({ timeZone });
      const email = `zone-${timeZone ? "set" : "unset"}@example.com`;
      const learner = await signUp(setup.runtime, setup.world, email);
      await buy(setup, learner, `pay_${timeZone ? "set" : "unset"}`);
      const [receipt] = await receiptsTo(setup.runtime, email);
      expect(receipt!.payload.text).toContain(date);
    }
    await setup.runtime.close();
  });

  it("sends receipts through the platform even when the school has a mailing team", async () => {
    // The school's team carries marketing only, so no school quota can ever
    // block a receipt (docs/wip/plan-limits.md, section 6).
    const setup = await setUp({ mailingTeam: true });
    const learner = await signUp(setup.runtime, setup.world, "team-buyer@example.com");
    await buy(setup, learner, "pay_team");
    expect(await receiptsTo(setup.runtime, "team-buyer@example.com")).toEqual([
      expect.objectContaining({
        provider: "system",
        type: "send_system_email",
        payload: expect.objectContaining({ stream: "transactional" }),
      }),
    ]);
    await setup.runtime.close();
  });

  it("confirms a free checkout once, without a sale alert", async () => {
    const setup = await setUp();
    const learner = await signUp(setup.runtime, setup.world, "free@example.com");
    const started = await checkout(setup.runtime, learner, setup.freePlanId);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ status: "paid" });
    const receipts = await receiptsTo(setup.runtime, "free@example.com");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.payload.subject).toBe("You're in: Paid course | School A");
    expect(receipts[0]!.payload.text).toContain("Amount: Free");
    expect(
      await saleNotifications(setup.runtime, setup.world.owner.email),
    ).toHaveLength(0);
    await setup.runtime.close();
  });

  it("sends a short receipt for a renewal, without another sale alert", async () => {
    const setup = await setUp();
    await firstSaleCelebrated(setup);
    const learner = await signUp(setup.runtime, setup.world, "renewal@example.com");
    const checkoutId = await buy(setup, learner, "pay_installment_1");
    const second = await webhook(
      setup.runtime,
      "evt-installment-2",
      paid(checkoutId, "pay_installment_2"),
    );
    expect(second.status).toBe(200);
    const receipts = await receiptsTo(setup.runtime, "renewal@example.com");
    expect(receipts.map((receipt) => receipt.payload.subject)).toEqual([
      "Your receipt for Paid course | School A",
      "Payment received for Paid course | School A",
    ]);
    expect(
      await saleNotifications(setup.runtime, setup.world.owner.email),
    ).toHaveLength(1);
    await setup.runtime.close();
  });

  it("says which payment of an installment plan was made", async () => {
    const setup = await setUp();
    await firstSaleCelebrated(setup);
    await setup.runtime.db
      .update(schema.storefrontPlans)
      .set({ kind: "installment", installmentCount: 3 })
      .where(eq(schema.storefrontPlans.publicId, setup.paidPlanId));
    const learner = await signUp(setup.runtime, setup.world, "parts@example.com");
    const checkoutId = await buy(setup, learner, "pay_part_1");
    const second = await webhook(
      setup.runtime,
      "evt-part-2",
      paid(checkoutId, "pay_part_2"),
    );
    expect(second.status).toBe(200);
    const receipts = await receiptsTo(setup.runtime, "parts@example.com");
    expect(receipts.map((receipt) => receipt.payload.text)).toEqual([
      expect.stringContaining("Payment 1 of 3"),
      expect.stringContaining("Payment 2 of 3"),
    ]);
    const [sale] = await setup.runtime.db
      .select({ body: schema.notifications.body })
      .from(schema.notifications)
      .where(eq(schema.notifications.type, "new_sale"));
    expect(sale?.body).toContain("for $25.00 (payment 1 of 3).");
    await setup.runtime.close();
  });

  it("still sends a renewal's receipt while the school is suspended", async () => {
    const setup = await setUp();
    const learner = await signUp(setup.runtime, setup.world, "charged@example.com");
    const checkoutId = await buy(setup, learner, "pay_before_suspension");
    await setup.runtime.db
      .update(schema.schools)
      .set({ status: "suspended" })
      .where(eq(schema.schools.id, setup.world.schoolA.id));
    const renewal = await webhook(
      setup.runtime,
      "evt-while-suspended",
      paid(checkoutId, "pay_while_suspended"),
    );
    expect(renewal.status).toBe(200);
    const receipts = await receiptsTo(setup.runtime, "charged@example.com");
    expect(receipts.map((receipt) => receipt.payload.subject)).toEqual([
      "Your receipt for Paid course | School A",
      "Payment received for Paid course | School A",
    ]);
    await setup.runtime.close();
  });

  it("sends a receipt and a sale alert for a paid community join", async () => {
    const setup = await setUp();
    const [community] = await setup.runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, setup.world.schoolA.id));
    await setup.runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.id, community!.id));
    const plan = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: setup.adminHeaders,
      body: {
        name: "Members",
        kind: "one_time",
        type: "onetime",
        amountMinor: 4000,
        providerProductId: "community-once",
        includedProducts: [setup.productId],
      },
    });
    expect(plan.status).toBe(201);
    await firstSaleCelebrated(setup);
    const learner = await signUp(setup.runtime, setup.world, "joiner@example.com");
    const started = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/checkout`,
      headers: { ...learner, "idempotency-key": "community-join" },
      body: { planId: (plan.body as { id: string }).id, returnUrl: RETURN_URL },
    });
    expect(started.status).toBe(201);
    const event = {
      type: "payment.succeeded",
      data: {
        payment_id: "pay_community",
        amount: 4000,
        currency: "USD",
        metadata: {
          courselit_community_checkout_id: (started.body as { id: string }).id,
        },
      },
    };
    expect((await webhook(setup.runtime, "evt-community", event)).status).toBe(200);
    expect((await webhook(setup.runtime, "evt-community-again", event)).status).toBe(
      200,
    );

    const receipts = await receiptsTo(setup.runtime, "joiner@example.com");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.payload.text).toContain("$40.00");
    expect(receipts[0]!.payload.text).toContain("Included with your plan: Paid course");
    expect(await saleNotifications(setup.runtime, setup.world.owner.email)).toEqual([
      { title: `New paid member: ${community!.name}`, href: "/community/memberships" },
    ]);

    // A renewal lists the plan only.
    const renewal = structuredClone(event);
    renewal.data.payment_id = "pay_community_renewal";
    expect((await webhook(setup.runtime, "evt-community-renewal", renewal)).status).toBe(200);
    const all = await receiptsTo(setup.runtime, "joiner@example.com");
    expect(all).toHaveLength(2);
    expect(all[1]!.payload.text).not.toContain("Included with your plan");
    await setup.runtime.close();
  });
});

describe.serial("commerce: learner purchases", () => {
  it("lists only the caller's purchases at this school and shows refunds", async () => {
    const setup = await setUp();
    const alice = await signUp(setup.runtime, setup.world, "alice@example.com");
    const bob = await signUp(setup.runtime, setup.world, "bob@example.com");
    const aliceCheckout = await buy(setup, alice, "pay_alice");
    await buy(setup, bob, "pay_bob");

    const list = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: alice,
    });
    expect(list.status).toBe(200);
    const items = (list.body as { items: Array<Record<string, unknown>> }).items;
    expect(items).toEqual([
      expect.objectContaining({
        orderId: aliceCheckout,
        resourceType: "product",
        resourceId: setup.productId,
        title: "Paid course",
        productKind: "course",
        planName: "Lifetime",
        planKind: "one_time",
        amountMinor: 2500,
        currency: "USD",
        status: "paid",
      }),
    ]);

    const refunded = await webhook(setup.runtime, "evt-refund-alice", {
      type: "payment.refunded",
      data: { payment_id: "pay_alice" },
    });
    expect(refunded.status).toBe(200);
    const afterRefund = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: alice,
    });
    expect(afterRefund.body).toMatchObject({ items: [{ status: "refunded" }] });

    // Bob still sees only his own, still-paid purchase.
    const bobs = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: bob,
    });
    expect(bobs.body).toMatchObject({
      items: [{ status: "paid", orderId: expect.not.stringMatching(aliceCheckout) }],
    });
    expect((bobs.body as { items: unknown[] }).items).toHaveLength(1);

    // Signed out, or signed in to another school, there is nothing to read.
    expect(
      (
        await dispatch(setup.runtime, {
          method: "GET",
          path: "/v1/learner/purchases",
          headers: { "x-school-id": setup.world.schoolA.publicId },
        })
      ).status,
    ).toBe(401);
    const otherSchool = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: { ...alice, "x-school-id": setup.world.schoolB.publicId },
    });
    expect(otherSchool.status === 200 ? otherSchool.body : { items: [] }).toEqual({
      items: [],
    });
    await setup.runtime.close();
  });
});

describe.serial("commerce: sale alerts", () => {
  it("alerts the staff who manage products, respecting their preferences", async () => {
    const setup = await setUp();
    // The member can no longer manage products, so the sale isn't theirs to see.
    await setup.runtime.db
      .update(schema.memberships)
      .set({ permissions: ["products:read"] })
      .where(eq(schema.memberships.isOwner, false));
    await firstSaleCelebrated(setup);
    const learner = await signUp(setup.runtime, setup.world, "first-sale@example.com");
    await buy(setup, learner, "pay_first_sale");
    expect(await saleNotifications(setup.runtime, setup.world.owner.email)).toEqual([
      {
        title: "New sale: Paid course",
        href: `/products/${setup.productId}/customers`,
      },
    ]);
    expect(
      await saleNotifications(setup.runtime, setup.world.member.email),
    ).toHaveLength(0);
    const ownerAlertEmails = (await emailJobs(setup.runtime)).filter(
      (job) =>
        job.payload.to === setup.world.owner.email &&
        job.payload.subject === "New sale: Paid course | School A",
    );
    expect(ownerAlertEmails).toHaveLength(1);
    expect(ownerAlertEmails[0]!.provider).toBe("system");

    // The owner turns sale alerts off in the app and by email.
    const off = await dispatch(setup.runtime, {
      method: "PATCH",
      path: "/v1/notification-preferences/new_sale",
      headers: setup.adminHeaders,
      body: { appEnabled: false, emailEnabled: false },
    });
    expect(off.status).toBe(200);
    const another = await signUp(setup.runtime, setup.world, "second-sale@example.com");
    await buy(setup, another, "pay_second_sale");
    expect(
      await saleNotifications(setup.runtime, setup.world.owner.email),
    ).toHaveLength(1);
    expect(
      (await emailJobs(setup.runtime)).filter(
        (job) =>
          job.payload.to === setup.world.owner.email &&
          job.payload.subject === "New sale: Paid course | School A",
      ),
    ).toHaveLength(1);
    // The buyer still gets their receipt.
    expect(await receiptsTo(setup.runtime, "second-sale@example.com")).toHaveLength(1);
    await setup.runtime.close();
  });
});

describe("enrolment and milestone alert text", () => {
  const community = {
    resourceType: "community" as const,
    resourceId: "com_1",
    title: "Makers",
    planName: "Free",
  };

  it("calls a free community join the first member, with next steps", () => {
    const alert = milestoneAlertText("first_learner", community, "Ada", "$0.00");
    expect(alert.title).toBe("Your first member: Makers");
    expect(alert.body).toStartWith(
      "Congratulations on your first member! Ada joined Makers (Free).",
    );
    expect(alert.email.steps.map((step) => step.link)).toEqual([
      { label: "See your members", href: "/community/memberships" },
      { label: "Create a sequence", href: "/marketing/sequences" },
    ]);
  });

  it("names the amount of a first paid community join", () => {
    const alert = milestoneAlertText(
      "first_sale",
      { ...community, planName: "Monthly" },
      "Ada",
      "$40.00",
    );
    expect(alert.title).toBe("Your first sale: Makers");
    expect(alert.email.paragraphs[0]).toBe(
      "Congratulations on your first sale! Ada joined Makers (Monthly) for $40.00.",
    );
  });

  it("describes a free product enrolment", () => {
    expect(enrolmentAlertText({ title: "Intro", planName: "Free" }, "Ada")).toEqual({
      title: "New enrollment: Intro",
      body: "Ada enrolled in Intro for free.",
    });
    expect(enrolmentAlertText({ title: "Intro", planName: "Scholarship" }, "Ada").body).toBe(
      "Ada enrolled in Intro (Scholarship) for free.",
    );
  });

  it("says a free download was got, not enrolled in", () => {
    const download = {
      resourceType: "product" as const,
      resourceId: "prd_1",
      productKind: "download" as const,
      title: "Client tracker",
      planName: "Free",
    };
    const alert = milestoneAlertText("first_learner", download, "Ada", "$0.00");
    expect(alert.email.paragraphs[0]).toBe(
      "Congratulations on your first learner! Ada got Client tracker (Free).",
    );
    expect(alert.body).not.toContain("enrolled");
    expect(alert.body).not.toContain("settled in");
    expect(alert.body).toContain(
      "Next: ask Ada for a testimonial once they've had a chance to use it,",
    );
    expect(alert.email.steps[0]?.text).toStartWith(
      "Ask Ada for a testimonial once they've had a chance to use it.",
    );
    expect(enrolmentAlertText(download, "Ada")).toEqual({
      title: "New download: Client tracker",
      body: "Ada got Client tracker for free.",
    });
  });

  it("keeps the course wording for a first course learner", () => {
    const alert = milestoneAlertText(
      "first_learner",
      {
        resourceType: "product",
        resourceId: "prd_2",
        productKind: "course",
        title: "Intro",
        planName: "Free",
      },
      "Ada",
      "$0.00",
    );
    expect(alert.email.paragraphs[0]).toBe(
      "Congratulations on your first learner! Ada enrolled in Intro (Free).",
    );
    expect(alert.email.steps[0]?.text).toStartWith(
      "Ask Ada for a testimonial once they've settled in.",
    );
  });

  it("lists next steps in the email with escaped text and links", () => {
    const rendered = renderSchoolEmail({
      schoolName: "School <A>",
      paragraphs: ["Hello"],
      steps: [{ text: "Ask <Ada>", link: { label: "Go", url: "https://a.test/x?y=1&z=2" } }],
    });
    expect(rendered.html).toContain(
      '<li style="margin:0 0 8px;font-size:16px;line-height:1.6;color:#111827">Ask &lt;Ada&gt; <a href="https://a.test/x?y=1&amp;z=2"',
    );
    expect(rendered.text).toContain("- Ask <Ada> Go: https://a.test/x?y=1&z=2");
  });
});

describe.serial("commerce: enrolment alerts and milestones", () => {
  it("celebrates the first paid sale once, then sends the usual sale alerts", async () => {
    const setup = await setUp();
    const first = await signUp(setup.runtime, setup.world, "first-buyer@example.com");
    const checkoutId = await buy(setup, first, "pay_first");
    // A redelivered webhook celebrates nothing twice.
    await webhook(setup.runtime, "evt-pay_first-again", paid(checkoutId, "pay_first"));

    const celebrations = await ownerNotifications(setup, "first_sale");
    expect(celebrations).toEqual([
      {
        title: "Your first sale: Paid course",
        body: expect.stringContaining(
          "Congratulations on your first sale! first-buyer bought Paid course (Lifetime) for $25.00.",
        ),
        href: `/products/${setup.productId}/customers`,
      },
    ]);
    expect(celebrations[0]!.body).toContain("testimonial");
    expect(celebrations[0]!.body).toContain("welcome sequence");
    // It stands in for the usual alert, and a paid purchase is no free enrolment.
    expect(await ownerNotifications(setup, "new_sale")).toHaveLength(0);
    expect(await ownerNotifications(setup, "new_enrolment")).toHaveLength(0);
    expect(await ownerNotifications(setup, "first_learner")).toHaveLength(0);

    const emails = await ownerEmails(setup, "Your first sale: Paid course | School A");
    expect(emails).toHaveLength(1);
    const email = emails[0]!.payload;
    expect(email.text).toContain("Here's what to do next:");
    expect(email.text).toContain(
      `See your customers: ${adminSiteUrl()}/products/${setup.productId}/customers`,
    );
    expect(email.text).toContain(
      `Create a sequence: ${adminSiteUrl()}/marketing/sequences`,
    );
    expect(email.html).toContain(`href="${adminSiteUrl()}/marketing/sequences"`);

    const second = await signUp(setup.runtime, setup.world, "second-buyer@example.com");
    await buy(setup, second, "pay_second");
    expect(await ownerNotifications(setup, "first_sale")).toHaveLength(1);
    expect(await ownerNotifications(setup, "new_sale")).toEqual([
      expect.objectContaining({ title: "New sale: Paid course" }),
    ]);

    // A free enrolment after paying customers isn't the first learner.
    const free = await signUp(setup.runtime, setup.world, "later-free@example.com");
    expect((await checkout(setup.runtime, free, setup.freePlanId)).status).toBe(201);
    expect(await ownerNotifications(setup, "first_learner")).toHaveLength(0);
    expect(await ownerNotifications(setup, "new_enrolment")).toHaveLength(1);
    await setup.runtime.close();
  });

  it("doesn't celebrate in a school that sold before milestones existed", async () => {
    const setup = await setUp();
    const first = await signUp(setup.runtime, setup.world, "old-buyer@example.com");
    await buy(setup, first, "pay_old");
    // As if the sale happened before the celebration was recorded.
    await setup.runtime.db.delete(schema.notifications);
    await setup.runtime.db
      .delete(schema.paymentNotifications)
      .where(
        eq(
          schema.paymentNotifications.paymentPublicId,
          `milestone:first_sale:${setup.world.schoolA.id}`,
        ),
      );
    const next = await signUp(setup.runtime, setup.world, "new-buyer@example.com");
    await buy(setup, next, "pay_new");
    expect(await ownerNotifications(setup, "first_sale")).toHaveLength(0);
    expect(await ownerNotifications(setup, "new_sale")).toHaveLength(1);
    await setup.runtime.close();
  });

  it("celebrates the first learner, then alerts on free enrolments as preferences allow", async () => {
    const setup = await setUp();
    const first = await signUp(setup.runtime, setup.world, "first-free@example.com");
    expect((await checkout(setup.runtime, first, setup.freePlanId)).status).toBe(201);
    expect(await ownerNotifications(setup, "first_learner")).toEqual([
      {
        title: "Your first learner: Paid course",
        body: expect.stringContaining(
          "Congratulations on your first learner! first-free enrolled in Paid course (Free access).",
        ),
        href: `/products/${setup.productId}/customers`,
      },
    ]);
    expect(await ownerNotifications(setup, "new_enrolment")).toHaveLength(0);
    expect(
      await ownerEmails(setup, "Your first learner: Paid course | School A"),
    ).toHaveLength(1);

    const second = await signUp(setup.runtime, setup.world, "second-free@example.com");
    expect((await checkout(setup.runtime, second, setup.freePlanId)).status).toBe(201);
    expect(await ownerNotifications(setup, "first_learner")).toHaveLength(1);
    expect(await ownerNotifications(setup, "new_enrolment")).toEqual([
      {
        title: "New enrollment: Paid course",
        body: "second-free enrolled in Paid course for free.",
        href: `/products/${setup.productId}/customers`,
      },
    ]);
    expect(
      await ownerEmails(setup, "New enrollment: Paid course | School A"),
    ).toHaveLength(1);
    // Free enrolments are no sales.
    expect(await ownerNotifications(setup, "new_sale")).toHaveLength(0);
    expect(await ownerNotifications(setup, "first_sale")).toHaveLength(0);

    const preferences = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/notification-preferences",
      headers: setup.adminHeaders,
    });
    expect((preferences.body as { items: unknown[] }).items).toContainEqual({
      type: "new_enrolment",
      appEnabled: true,
      emailEnabled: true,
    });
    const off = await dispatch(setup.runtime, {
      method: "PATCH",
      path: "/v1/notification-preferences/new_enrolment",
      headers: setup.adminHeaders,
      body: { appEnabled: false, emailEnabled: false },
    });
    expect(off.status).toBe(200);
    const third = await signUp(setup.runtime, setup.world, "third-free@example.com");
    expect((await checkout(setup.runtime, third, setup.freePlanId)).status).toBe(201);
    expect(await ownerNotifications(setup, "new_enrolment")).toHaveLength(1);
    expect(
      await ownerEmails(setup, "New enrollment: Paid course | School A"),
    ).toHaveLength(1);
    // The learner still gets their confirmation.
    expect(await receiptsTo(setup.runtime, "third-free@example.com")).toHaveLength(1);
    await setup.runtime.close();
  });

  it("doesn't call a free enrolment the first learner when someone already has access", async () => {
    const setup = await setUp();
    const granted = await signUp(setup.runtime, setup.world, "granted@example.com");
    const [account] = await setup.runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "granted@example.com"));
    expect(granted.cookie).toBeTruthy();
    const now = setup.clock.now();
    await setup.runtime.db.insert(schema.learnerMemberships).values({
      id: uuidv7(setup.clock),
      publicId: `mem_granted`,
      schoolId: setup.world.schoolA.id,
      schoolAccountId: account!.id,
      entityType: "product",
      entityId: setup.productId,
      status: "active",
      createdAt: new Date(now.getTime() - 60_000),
      updatedAt: now,
    });
    const learner = await signUp(setup.runtime, setup.world, "not-first@example.com");
    expect((await checkout(setup.runtime, learner, setup.freePlanId)).status).toBe(201);
    expect(await ownerNotifications(setup, "first_learner")).toHaveLength(0);
    expect(await ownerNotifications(setup, "new_enrolment")).toHaveLength(1);
    await setup.runtime.close();
  });

  it("still asks staff to approve a first sale that is a paid join request", async () => {
    const setup = await setUp();
    const [community] = await setup.runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, setup.world.schoolA.id));
    await setup.runtime.db
      .update(schema.communities)
      .set({ enabled: true, autoAcceptMembers: false })
      .where(eq(schema.communities.id, community!.id));
    const plan = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/communities/${community!.publicId}/plans`,
      headers: setup.adminHeaders,
      body: {
        name: "Members",
        kind: "one_time",
        type: "onetime",
        amountMinor: 4000,
        providerProductId: "community-once",
      },
    });
    expect(plan.status).toBe(201);
    const learner = await signUp(setup.runtime, setup.world, "requester@example.com");
    const started = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/communities/${community!.publicId}/checkout`,
      headers: { ...learner, "idempotency-key": "community-request" },
      body: {
        planId: (plan.body as { id: string }).id,
        returnUrl: RETURN_URL,
        joiningReason: "I'd like to join",
      },
    });
    expect(started.status).toBe(201);
    const event = {
      type: "payment.succeeded",
      data: {
        payment_id: "pay_request",
        amount: 4000,
        currency: "USD",
        metadata: {
          courselit_community_checkout_id: (started.body as { id: string }).id,
        },
      },
    };
    expect((await webhook(setup.runtime, "evt-request", event)).status).toBe(200);
    expect(await ownerNotifications(setup, "first_sale")).toEqual([
      expect.objectContaining({
        title: `Your first sale: ${community!.name}`,
        href: "/community/memberships",
      }),
    ]);
    expect(await ownerNotifications(setup, "new_sale")).toEqual([
      expect.objectContaining({ title: `New paid join request: ${community!.name}` }),
    ]);
    await setup.runtime.close();
  });
});

describe.serial("commerce: digital downloads", () => {
  it("lets a buyer create a download link for a purchased download", async () => {
    const setup = await setUp({ kind: "download" });
    const learner = await signUp(setup.runtime, setup.world, "downloader@example.com");
    const before = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/products/${setup.productId}/download`,
      headers: learner,
      body: {},
    });
    expect(before.status).toBe(403);
    await buy(setup, learner, "pay_download");
    const link = await dispatch(setup.runtime, {
      method: "POST",
      path: `/v1/learner/products/${setup.productId}/download`,
      headers: learner,
      body: {},
    });
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ token: expect.any(String) });
    // The receipt links to the product page that has the download button.
    const [receipt] = await receiptsTo(setup.runtime, "downloader@example.com");
    expect(receipt!.payload.html).toContain(`/dashboard/courses/${setup.productId}`);
    expect(receipt!.payload.html).toContain("Open Starter kit");
    // The purchases page knows it is a download.
    const purchases = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: learner,
    });
    expect(purchases.body).toMatchObject({ items: [{ productKind: "download" }] });
    await setup.runtime.close();
  });

  it("puts the download button on every storefront path to a purchased download", () => {
    const read = (relative: string) =>
      readFileSync(path.join(import.meta.dir, "../../storefront", relative), "utf8");
    const action = read("components/download-product-action.tsx");
    expect(action).toContain("/api/v1/learner/products/");
    expect(action).toContain("/download");
    expect(action).toContain("/api/v1/learner/downloads/");

    // "My products" and the checkout's Continue both open the course viewer…
    expect(read("components/dashboard/learner-products.tsx")).toContain("`/course/");
    expect(read("components/public-checkout-session.tsx")).toContain("`/course/");
    // …which renders the download action for downloads instead of jumping to
    // the first file.
    const viewer = read("components/public-course-viewer.tsx");
    expect(viewer).toContain("<DownloadProductAction");
    expect(viewer).toContain('product.kind === "download" && product.enrolled');
    expect(viewer).toContain('if (product.kind === "download") return;');
    // Emails link to the dashboard product page, which has it too.
    expect(
      read("app/schools/[schoolId]/(loggedin)/dashboard/courses/[productId]/page.tsx"),
    ).toContain("<DownloadProductAction");
  });
});
