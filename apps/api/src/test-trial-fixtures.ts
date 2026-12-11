/**
 * Test fixtures for free trials: trial state written straight to the
 * database, since no plan can be given a trial through the API yet.
 */
import { expect } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

export const TRIAL_NOW = new Date("2026-04-01T00:00:00.000Z");
export const DAY = 86_400_000;

/** A clock the test moves forward by hand. */
export function movableClock(start: Date): Clock & { advance(ms: number): void } {
  let at = start.getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

export type TrialSetup = Awaited<ReturnType<typeof setUpTrials>>;

/** A school with a published subscription course and a paid community plan. */
export async function setUpTrials() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = movableClock(TRIAL_NOW);
  const provider = new MemoryPaymentProvider();
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: adminHeaders,
    body: { kind: "course", title: "Exam prep", description: "" },
  });
  expect(product.status).toBe(201);
  const productPublicId = (product.body as { id: string }).id;
  const productPlan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productPublicId}/plans`,
    headers: adminHeaders,
    body: {
      name: "Monthly",
      kind: "subscription",
      amountMinor: 2900,
      billingInterval: "month",
      providerProductId: "price_monthly",
    },
  });
  expect(productPlan.status).toBe(201);
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  const communityPlan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${community!.publicId}/plans`,
    headers: adminHeaders,
    body: {
      name: "Members",
      kind: "subscription",
      type: "subscription",
      subscriptionMonthlyAmount: 12,
      amountMinor: 1200,
      billingInterval: "month",
      providerProductId: "community-monthly",
    },
  });
  expect(communityPlan.status).toBe(201);
  const [productRow] = await runtime.db
    .select()
    .from(schema.products)
    .where(eq(schema.products.publicId, productPublicId));
  const plans = await runtime.db
    .select()
    .from(schema.storefrontPlans)
    .where(eq(schema.storefrontPlans.schoolId, world.schoolA.id));
  const plan = (publicId: string) => plans.find((row) => row.publicId === publicId)!;
  const productPlanRow = plan((productPlan.body as { id: string }).id);
  const communityPlanRow = plan((communityPlan.body as { id: string }).id);
  await runtime.db
    .update(schema.storefrontPlans)
    .set({ trialDays: 7 })
    .where(eq(schema.storefrontPlans.id, productPlanRow.id));
  await runtime.db
    .update(schema.storefrontPlans)
    .set({ trialDays: 7 })
    .where(eq(schema.storefrontPlans.id, communityPlanRow.id));
  return {
    clock,
    runtime,
    world,
    product: productRow!,
    productPlan: productPlanRow,
    community: community!,
    communityPlan: communityPlanRow,
  };
}

export async function signUpLearner(
  runtime: Runtime,
  world: SeededWorld,
  email: string,
) {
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
  const [account] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.email, email),
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
      ),
    );
  return {
    schoolAccountId: account!.id,
    headers: {
      cookie: (response.headers?.["Set-Cookie"] ?? "").split(";", 1)[0]!,
      "x-school-id": world.schoolA.publicId,
    },
  };
}

export type TrialOptions = {
  trialDays?: number;
  /** The subscription's trial end; defaults to `trialDays` after now. */
  trialEndsAt?: Date;
  cancelAt?: Date | null;
  status?: "active" | "past_due" | "cancelled" | "expired";
  trialConvertedAt?: Date | null;
  /** Leave the subscription row out (the email falls back to the attempt). */
  withoutSubscription?: boolean;
};

/** A trial that started now: the attempt, its active membership and its
 * subscription, as the trial-start transition leaves them. */
export async function startTrial(
  setup: TrialSetup,
  resourceType: "product" | "community",
  schoolAccountId: string,
  options: TrialOptions = {},
) {
  const { runtime, clock, world } = setup;
  const now = clock.now();
  const trialDays = options.trialDays ?? 7;
  const trialEndsAt = options.trialEndsAt ?? new Date(now.getTime() + trialDays * DAY);
  const plan = resourceType === "product" ? setup.productPlan : setup.communityPlan;
  const attemptId = uuidv7(clock);
  const attemptPublicId = `chk_${attemptId.slice(-12)}`;
  const membershipId = uuidv7(clock);
  const providerSubscriptionId = `sub_${attemptId.slice(-12)}`;
  const attempt = {
    id: attemptId,
    publicId: attemptPublicId,
    schoolId: world.schoolA.id,
    schoolAccountId,
    planId: plan.id,
    membershipId,
    provider: "stripe" as const,
    idempotencyKey: `trial-${attemptId}`,
    status: "trial_started" as const,
    currency: "USD",
    amountMinor: plan.amountMinor,
    trialDays,
    trialEndsAt,
    createdAt: now,
    updatedAt: now,
    completedAt: now,
  };
  if (resourceType === "product") {
    await runtime.db
      .insert(schema.storefrontCheckoutAttempts)
      .values({ ...attempt, productId: setup.product.id });
  } else {
    await runtime.db
      .insert(schema.communityCheckoutAttempts)
      .values({ ...attempt, communityId: setup.community.id });
  }
  await runtime.db.insert(schema.learnerMemberships).values({
    id: membershipId,
    publicId: `mem_${membershipId.slice(-12)}`,
    schoolId: world.schoolA.id,
    schoolAccountId,
    entityType: resourceType,
    entityId:
      resourceType === "product" ? setup.product.publicId : setup.community.publicId,
    paymentPlanId: plan.publicId,
    status: "active",
    role: resourceType === "community" ? "post" : null,
    subscriptionId: providerSubscriptionId,
    sessionId: attemptPublicId,
    createdAt: now,
    updatedAt: now,
  });
  let subscriptionId: string | null = null;
  if (!options.withoutSubscription) {
    subscriptionId = uuidv7(clock);
    const subscription = {
      id: subscriptionId,
      publicId: `sub_${subscriptionId.slice(-12)}`,
      checkoutId: attemptId,
      providerSubscriptionId,
      status: options.status ?? ("active" as const),
      currentPeriodEnd: trialEndsAt,
      cancelAt: options.cancelAt ?? null,
      trialEndsAt,
      trialConvertedAt: options.trialConvertedAt ?? null,
      createdAt: now,
      updatedAt: now,
    };
    if (resourceType === "product") {
      await runtime.db.insert(schema.storefrontSubscriptions).values(subscription);
    } else {
      await runtime.db
        .insert(schema.communitySubscriptions)
        .values({ ...subscription, membershipId });
    }
  }
  return { attemptId, attemptPublicId, membershipId, subscriptionId, trialEndsAt };
}

/** Records the first payment after a trial, as conversion would. */
export async function recordConversion(
  setup: TrialSetup,
  resourceType: "product" | "community",
  trial: Awaited<ReturnType<typeof startTrial>>,
  providerPaymentId: string,
) {
  const { runtime, clock } = setup;
  const now = clock.now();
  const amountMinor =
    resourceType === "product"
      ? setup.productPlan.amountMinor
      : setup.communityPlan.amountMinor;
  const paymentId = uuidv7(clock);
  const payment = {
    id: paymentId,
    publicId: `pay_${paymentId.slice(-12)}`,
    checkoutId: trial.attemptId,
    membershipId: trial.membershipId,
    providerPaymentId,
    kind: "subscription" as const,
    status: "succeeded" as const,
    currency: "USD",
    amountMinor,
    occurredAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const invoice = {
    id: uuidv7(clock),
    publicId: `inv_${paymentId.slice(-12)}`,
    paymentId,
    checkoutId: trial.attemptId,
    membershipId: trial.membershipId,
    status: "paid" as const,
    currency: "USD",
    amountMinor,
    issuedAt: now,
    updatedAt: now,
  };
  if (resourceType === "product") {
    await runtime.db.insert(schema.storefrontPayments).values(payment);
    await runtime.db
      .insert(schema.storefrontInvoices)
      .values({ ...invoice, paidAt: now, createdAt: now });
    await runtime.db
      .update(schema.storefrontCheckoutAttempts)
      .set({ status: "paid", completedAt: now })
      .where(eq(schema.storefrontCheckoutAttempts.id, trial.attemptId));
    if (trial.subscriptionId) {
      await runtime.db
        .update(schema.storefrontSubscriptions)
        .set({ trialConvertedAt: now })
        .where(eq(schema.storefrontSubscriptions.id, trial.subscriptionId));
    }
  } else {
    await runtime.db.insert(schema.communityPayments).values(payment);
    await runtime.db.insert(schema.communityInvoices).values(invoice);
    await runtime.db
      .update(schema.communityCheckoutAttempts)
      .set({ status: "paid", completedAt: now })
      .where(eq(schema.communityCheckoutAttempts.id, trial.attemptId));
    if (trial.subscriptionId) {
      await runtime.db
        .update(schema.communitySubscriptions)
        .set({ trialConvertedAt: now })
        .where(eq(schema.communitySubscriptions.id, trial.subscriptionId));
    }
  }
}

export async function emailsTo(runtime: Runtime, email: string) {
  const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
  return jobs
    .filter(
      (job) => job.type === "send_school_email" || job.type === "send_system_email",
    )
    .map((job) => job.payload as SendSchoolEmailPayload)
    .filter((payload) => payload.to === email);
}

export async function ownerNotifications(setup: TrialSetup) {
  return setup.runtime.db
    .select({
      type: schema.notifications.type,
      title: schema.notifications.title,
      body: schema.notifications.body,
      href: schema.notifications.href,
    })
    .from(schema.notifications)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.notifications.schoolAccountId),
    )
    .where(eq(schema.schoolAccounts.email, setup.world.owner.email));
}

export async function membershipStatus(runtime: Runtime, membershipId: string) {
  const [row] = await runtime.db
    .select({ status: schema.learnerMemberships.status })
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.id, membershipId));
  return row?.status ?? null;
}
