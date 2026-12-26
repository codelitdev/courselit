import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import {
  hasConfiguredPaymentProvider,
  purchasablePlans,
} from "@courselit/api-contract/payment-readiness";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { paymentSettingsConfigured } from "./payment-readiness.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { addLiveDownloadFile } from "./test-download-files.js";
import { signInLearner } from "./test-learner-auth.js";
import { ensureLiveLesson } from "./test-live-lesson.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

async function setup(options: { override?: boolean } = {}) {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({
    clock,
    ...(options.override ? { paymentProvider: new MemoryPaymentProvider() } : {}),
  });
  const world = await seedWorld(runtime, clock);
  const headers = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  return { clock, runtime, world, headers };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const PAID_PLAN = {
  name: "Lifetime",
  kind: "one_time",
  type: "onetime",
  oneTimeAmount: 49,
  amountMinor: 4900,
};
const INSTALLMENT_PLAN = {
  name: "Three payments",
  kind: "installment",
  type: "emi",
  emiAmount: 20,
  emiTotalInstallments: 3,
  amountMinor: 2000,
  installmentCount: 3,
};
const FREE_PLAN = { name: "Free", kind: "free", type: "free", amountMinor: 0 };

async function connectStripe(t: Setup) {
  await t.runtime.db
    .update(schema.schools)
    .set({
      paymentSettingsEncrypted: encryptIntegrationSecret(
        JSON.stringify({
          provider: "stripe",
          stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" },
        }),
      ),
    })
    .where(eq(schema.schools.id, t.world.schoolA.id));
}

async function createProduct(t: Setup, kind: "course" | "download" = "course") {
  const created = await dispatch(t.runtime, {
    method: "POST",
    path: "/v1/products",
    headers: t.headers,
    body: { title: `A ${kind}`, kind },
  });
  expect(created.status).toBe(201);
  return (created.body as { id: string }).id;
}

async function addPlan(t: Setup, productId: string, body: Record<string, unknown>) {
  return dispatch(t.runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: t.headers,
    body,
  });
}

/** Inserts a plan the way data saved before the rule (or before a disconnect) looks. */
async function insertPaidPlan(
  t: Setup,
  entityType: "product" | "community",
  entityId: string,
  isDefault = false,
) {
  const now = t.clock.now();
  const publicId = createPublicId("pln", t.clock);
  await t.runtime.db.insert(schema.storefrontPlans).values({
    id: uuidv7(t.clock),
    publicId,
    schoolId: t.world.schoolA.id,
    entityType,
    entityId,
    name: "Legacy paid",
    description: "",
    includedProducts: [],
    includesAllProducts: false,
    kind: "one_time",
    oneTimeAmount: 4900,
    amountMinor: 4900,
    status: "active",
    isDefault,
    createdBy: t.world.owner.id,
    createdAt: now,
    updatedAt: now,
  });
  return publicId;
}

function publish(t: Setup, productId: string, body: Record<string, unknown> = {}) {
  return dispatch(t.runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: t.headers,
    body: { status: "published", ...body },
  });
}

async function firstCommunity(t: Setup) {
  const rows = await t.runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, t.world.schoolA.id));
  return rows[0]!;
}

async function disableCommunity(t: Setup, communityId: string) {
  await t.runtime.db
    .update(schema.communities)
    .set({ enabled: false })
    .where(eq(schema.communities.id, communityId));
}

async function archiveCommunityPlans(t: Setup, communityPublicId: string) {
  await t.runtime.db
    .update(schema.storefrontPlans)
    .set({ status: "archived", isDefault: false })
    .where(
      and(
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, communityPublicId),
      ),
    );
}

const reason = (response: { body: unknown }) =>
  (response.body as { details?: { reason?: string } }).details?.reason;

describe("payment readiness rules", () => {
  it("reads the provider the same way as the admin", () => {
    expect(hasConfiguredPaymentProvider({})).toBe(false);
    expect(
      hasConfiguredPaymentProvider({
        provider: "stripe",
        stripe: { publishableKey: "pk", secretConfigured: false },
      }),
    ).toBe(false);
    expect(
      hasConfiguredPaymentProvider({
        provider: "razorpay",
        razorpay: { keyId: "rzp", secretConfigured: true },
      }),
    ).toBe(true);
    expect(paymentSettingsConfigured({})).toBe(false);
    expect(paymentSettingsConfigured({ provider: "stripe", stripe: { secretKey: "sk" } })).toBe(
      false,
    );
    expect(
      paymentSettingsConfigured({
        provider: "stripe",
        stripe: { publishableKey: "pk", secretKey: "sk" },
      }),
    ).toBe(true);
    // Keys for a provider that isn't selected don't count.
    expect(
      paymentSettingsConfigured({
        provider: "razorpay",
        stripe: { publishableKey: "pk", secretKey: "sk" },
      }),
    ).toBe(false);
  });

  it("keeps free plans and drops paid ones when payments are off", () => {
    const plans = [{ kind: "free" }, { kind: "one_time" }, { kind: "subscription" }];
    expect(purchasablePlans(plans, true)).toHaveLength(3);
    expect(purchasablePlans(plans, false)).toEqual([{ kind: "free" }]);
  });
});

describe.serial("product plans without a payment provider", () => {
  it("refuses paid plans, allows free ones, and allows paid ones once connected", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t);
      await ensureLiveLesson(t.runtime, productId);
      for (const body of [PAID_PLAN, INSTALLMENT_PLAN]) {
        const refused = await addPlan(t, productId, body);
        expect(refused.status).toBe(409);
        expect(reason(refused)).toBe("payment_provider_required");
      }
      const free = await addPlan(t, productId, FREE_PLAN);
      expect(free.status).toBe(201);
      const freeId = (free.body as { id: string }).id;

      // Turning the free plan into a paid one is refused too.
      const toPaid = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/plans/${freeId}`,
        headers: t.headers,
        body: { kind: "one_time", type: "onetime", oneTimeAmount: 10, amountMinor: 1000 },
      });
      expect(toPaid.status).toBe(409);
      expect(reason(toPaid)).toBe("payment_provider_required");
      // Free plans still save.
      const rename = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/plans/${freeId}`,
        headers: t.headers,
        body: { name: "Free forever" },
      });
      expect(rename.status).toBe(200);

      await connectStripe(t);
      expect((await addPlan(t, productId, PAID_PLAN)).status).toBe(201);
      const nowPaid = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/plans/${freeId}`,
        headers: t.headers,
        body: { kind: "subscription", type: "subscription", subscriptionMonthlyAmount: 5, billingInterval: "month", amountMinor: 500 },
      });
      expect(nowPaid.status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });

  it("treats the app's configured provider as connected", async () => {
    const t = await setup({ override: true });
    try {
      const productId = await createProduct(t);
      await ensureLiveLesson(t.runtime, productId);
      expect((await addPlan(t, productId, PAID_PLAN)).status).toBe(201);
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("going live", () => {
  it("refuses a product whose only plans are paid while no provider is connected", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t);
      await ensureLiveLesson(t.runtime, productId);
      await insertPaidPlan(t, "product", productId);
      const refused = await publish(t, productId);
      expect(refused.status).toBe(400);
      expect(reason(refused)).toBe("payment_provider_required");

      // A free plan next to it lets people in.
      expect((await addPlan(t, productId, FREE_PLAN)).status).toBe(201);
      expect((await publish(t, productId)).status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });

  it("publishes a paid-only product once a provider is connected", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t);
      await ensureLiveLesson(t.runtime, productId);
      await insertPaidPlan(t, "product", productId);
      await connectStripe(t);
      expect((await publish(t, productId)).status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });

  it("keeps saving other edits of a product that is already live", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t);
      await ensureLiveLesson(t.runtime, productId);
      await insertPaidPlan(t, "product", productId);
      await connectStripe(t);
      expect((await publish(t, productId)).status).toBe(200);
      // The school disconnects its provider afterwards.
      await t.runtime.db
        .update(schema.schools)
        .set({ paymentSettingsEncrypted: null })
        .where(eq(schema.schools.id, t.world.schoolA.id));
      const edited = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/products/${productId}`,
        headers: t.headers,
        body: { title: "Renamed", status: "published" },
      });
      expect(edited.status).toBe(200);
      // The sales page no longer offers the plan it can't sell.
      const listed = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/public/${t.world.schoolA.publicId}/products/${productId}/plans`,
        headers: {},
      });
      expect(listed.status).toBe(200);
      expect((listed.body as { items: unknown[] }).items).toEqual([]);
    } finally {
      await t.runtime.close();
    }
  });

  it("needs a live file before a download goes live", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t, "download");
      expect((await addPlan(t, productId, FREE_PLAN)).status).toBe(201);
      const empty = await publish(t, productId);
      expect(empty.status).toBe(400);
      expect(reason(empty)).toBe("download_files_required");

      await addLiveDownloadFile(t.runtime.db, t.clock, productId, "draft");
      const draftOnly = await publish(t, productId);
      expect(draftOnly.status).toBe(400);
      expect(reason(draftOnly)).toBe("download_files_required");

      await addLiveDownloadFile(t.runtime.db, t.clock, productId);
      expect((await publish(t, productId)).status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });

  it("needs a live lesson before a course goes live (#1353)", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t, "course");
      expect((await addPlan(t, productId, FREE_PLAN)).status).toBe(201);
      const empty = await publish(t, productId);
      expect(empty.status).toBe(400);
      expect(reason(empty)).toBe("course_lessons_required");

      const lesson = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/products/${productId}/lessons`,
        headers: t.headers,
        body: { title: "Welcome", type: "page" },
      });
      expect(lesson.status).toBe(201);
      const draftOnly = await publish(t, productId);
      expect(draftOnly.status).toBe(400);
      expect(reason(draftOnly)).toBe("course_lessons_required");

      await ensureLiveLesson(t.runtime, productId);
      expect((await publish(t, productId)).status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });

  it("refuses a community whose only plans are paid while no provider is connected", async () => {
    const t = await setup();
    try {
      const community = await firstCommunity(t);
      await disableCommunity(t, community.id);
      await archiveCommunityPlans(t, community.publicId);
      await insertPaidPlan(t, "community", community.publicId, true);
      const goLive = () =>
        dispatch(t.runtime, {
          method: "PATCH",
          path: `/v1/communities/${community.publicId}`,
          headers: t.headers,
          body: { enabled: true },
        });
      const refused = await goLive();
      expect(refused.status).toBe(400);
      expect(reason(refused)).toBe("payment_provider_required");

      await connectStripe(t);
      expect((await goLive()).status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });

  it("enables a community with a free plan without a provider", async () => {
    const t = await setup();
    try {
      const community = await firstCommunity(t);
      await disableCommunity(t, community.id);
      await archiveCommunityPlans(t, community.publicId);
      const free = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/communities/${community.publicId}/plans`,
        headers: t.headers,
        body: FREE_PLAN,
      });
      expect(free.status).toBe(201);
      const enabled = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/communities/${community.publicId}`,
        headers: t.headers,
        body: { enabled: true },
      });
      expect(enabled.status).toBe(200);
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("community plans without a payment provider", () => {
  it("refuses paid plans and lists only free ones on the join page", async () => {
    const t = await setup();
    try {
      const community = await firstCommunity(t);
      const refused = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/communities/${community.publicId}/plans`,
        headers: t.headers,
        body: PAID_PLAN,
      });
      expect(refused.status).toBe(409);
      expect(reason(refused)).toBe("payment_provider_required");

      const free = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/communities/${community.publicId}/plans`,
        headers: t.headers,
        body: { ...FREE_PLAN, name: "Free community" },
      });
      expect(free.status).toBe(201);
      const freeId = (free.body as { id: string }).id;
      const toPaid = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/community-plans/${freeId}`,
        headers: t.headers,
        body: { kind: "one_time", type: "onetime", oneTimeAmount: 10, amountMinor: 1000 },
      });
      expect(toPaid.status).toBe(409);
      expect(reason(toPaid)).toBe("payment_provider_required");

      const legacyPaid = await insertPaidPlan(t, "community", community.publicId);
      const kindsOf = (body: unknown) =>
        (body as { items: Array<{ id: string; kind: string }> }).items;

      const publicList = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/public/${t.world.schoolA.publicId}/communities/${community.publicId}/plans`,
        headers: {},
      });
      expect(publicList.status).toBe(200);
      expect(kindsOf(publicList.body).every((plan) => plan.kind === "free")).toBe(true);
      expect(kindsOf(publicList.body).some((plan) => plan.id === legacyPaid)).toBe(false);
      expect(kindsOf(publicList.body).some((plan) => plan.id === freeId)).toBe(true);

      await t.runtime.db
        .update(schema.communities)
        .set({ enabled: true })
        .where(eq(schema.communities.id, community.id));
      const signedIn = await signInLearner(
        t.runtime.db,
        { email: "joiner@example.com", schoolPublicId: t.world.schoolA.publicId },
        t.clock,
        "req_test",
      );
      if (!signedIn.ok) throw new Error("sign-in failed");
      const learnerList = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/learner/communities/${community.publicId}/plans`,
        headers: {
          cookie: `courselit.learner.session=${signedIn.token}`,
          "x-school-id": t.world.schoolA.publicId,
        },
      });
      expect(learnerList.status).toBe(200);
      expect(kindsOf(learnerList.body).some((plan) => plan.id === legacyPaid)).toBe(false);
      expect(kindsOf(learnerList.body).some((plan) => plan.id === freeId)).toBe(true);

      // Once payments are connected the paid plan is offered again.
      await connectStripe(t);
      const connected = await dispatch(t.runtime, {
        method: "GET",
        path: `/v1/public/${t.world.schoolA.publicId}/communities/${community.publicId}/plans`,
        headers: {},
      });
      expect(kindsOf(connected.body).some((plan) => plan.id === legacyPaid)).toBe(true);
    } finally {
      await t.runtime.close();
    }
  });

  it("lists free and paid product plans on the sales page only as buyable", async () => {
    const t = await setup();
    try {
      const productId = await createProduct(t);
      await ensureLiveLesson(t.runtime, productId);
      expect((await addPlan(t, productId, FREE_PLAN)).status).toBe(201);
      const paidId = await insertPaidPlan(t, "product", productId);
      expect((await publish(t, productId)).status).toBe(200);
      const list = () =>
        dispatch(t.runtime, {
          method: "GET",
          path: `/v1/public/${t.world.schoolA.publicId}/products/${productId}/plans`,
          headers: {},
        });
      const without = (await list()).body as { items: Array<{ id: string; kind: string }> };
      expect(without.items.map((plan) => plan.kind)).toEqual(["free"]);
      await connectStripe(t);
      const withProvider = (await list()).body as { items: Array<{ id: string }> };
      expect(withProvider.items.map((plan) => plan.id)).toContain(paidId);
      expect(withProvider.items).toHaveLength(2);
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("prices below the payment provider's minimum", () => {
  const priced = (amount: number) => ({
    name: "Cheap",
    kind: "one_time",
    type: "onetime",
    oneTimeAmount: amount,
  });

  for (const entity of ["product", "community"] as const) {
    it(`refuses them on a ${entity} plan, and keeps older ones editable`, async () => {
      const t = await setup();
      try {
        await connectStripe(t);
        const entityId =
          entity === "product"
            ? await createProduct(t)
            : (await firstCommunity(t)).publicId;
        if (entity === "community") await archiveCommunityPlans(t, entityId);
        const add = (amount: number) =>
          dispatch(t.runtime, {
            method: "POST",
            path:
              entity === "product"
                ? `/v1/products/${entityId}/plans`
                : `/v1/communities/${entityId}/plans`,
            headers: t.headers,
            body: priced(amount),
          });
        const refused = await add(0.1);
        expect(refused.status).toBe(400);
        expect((refused.body as { details: unknown }).details).toMatchObject({
          reason: "amount_below_minimum",
          minimumAmountMinor: 50,
          currency: "USD",
        });

        const created = await add(0.5);
        expect(created.status).toBe(201);
        const planId = (created.body as { id: string }).id;
        const edit = (body: Record<string, unknown>) =>
          dispatch(t.runtime, {
            method: "PATCH",
            path:
              entity === "product"
                ? `/v1/plans/${planId}`
                : `/v1/community-plans/${planId}`,
            headers: t.headers,
            body,
          });
        const lowered = await edit({ oneTimeAmount: 0.49 });
        expect(lowered.status).toBe(400);
        expect(reason(lowered)).toBe("amount_below_minimum");

        // Saved before prices were checked.
        await t.runtime.db
          .update(schema.storefrontPlans)
          .set({ oneTimeAmount: 0.1, amountMinor: 10 })
          .where(eq(schema.storefrontPlans.publicId, planId));
        expect((await edit({ name: "Renamed" })).status).toBe(200);
        expect((await edit({ oneTimeAmount: 5 })).status).toBe(200);
      } finally {
        await t.runtime.close();
      }
    });
  }
});

describe.serial("prices above what can be charged (#1389)", () => {
  for (const entity of ["product", "community"] as const) {
    it(`refuses them on a ${entity} plan, and keeps older ones editable`, async () => {
      const t = await setup();
      try {
        await connectStripe(t);
        const entityId =
          entity === "product"
            ? await createProduct(t)
            : (await firstCommunity(t)).publicId;
        if (entity === "community") await archiveCommunityPlans(t, entityId);
        const send = (method: string, path: string, body: unknown) =>
          dispatch(t.runtime, { method, path, headers: t.headers, body });
        const add = (amount: number) =>
          send(
            "POST",
            entity === "product"
              ? `/v1/products/${entityId}/plans`
              : `/v1/communities/${entityId}/plans`,
            { name: "Dear", type: "onetime", oneTimeAmount: amount },
          );
        // The last one is too large to hold as a whole number of cents.
        for (const amount of [1_000_000, 22_000_000, 1e15]) {
          const refused = await add(amount);
          expect(refused.status).toBe(400);
          expect(reason(refused)).toBe("amount_above_maximum");
        }
        expect(((await add(1_000_000)).body as { details: unknown }).details).toMatchObject({
          maximumAmountMinor: 99_999_999,
          currency: "USD",
        });

        const created = await add(999_999.99);
        expect(created.status).toBe(201);
        const planId = (created.body as { id: string }).id;
        const edit = (body: Record<string, unknown>) =>
          send(
            "PATCH",
            entity === "product" ? `/v1/plans/${planId}` : `/v1/community-plans/${planId}`,
            body,
          );
        const raised = await edit({ oneTimeAmount: 22_000_000 });
        expect(raised.status).toBe(400);
        expect(reason(raised)).toBe("amount_above_maximum");

        // Saved before prices were checked.
        await t.runtime.db
          .update(schema.storefrontPlans)
          .set({ oneTimeAmount: 2_000_000, amountMinor: 200_000_000 })
          .where(eq(schema.storefrontPlans.publicId, planId));
        expect((await edit({ name: "Renamed" })).status).toBe(200);
        expect((await edit({ oneTimeAmount: 5 })).status).toBe(200);
      } finally {
        await t.runtime.close();
      }
    });
  }
});
