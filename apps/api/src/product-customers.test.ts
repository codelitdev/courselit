import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

type Runtime = Awaited<ReturnType<typeof createPgliteRuntime>>;
type World = Awaited<ReturnType<typeof seedWorld>>;
type Clock = ReturnType<typeof freezeRuntimeClock>;

/** A membership of `noteA`: bought directly unless `values` say otherwise. */
async function addMembership(
  runtime: Runtime,
  clock: Clock,
  world: World,
  values: Partial<typeof schema.learnerMemberships.$inferInsert> & {
    schoolAccountId: string;
  },
) {
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("lrm", clock),
    schoolId: world.schoolA.id,
    entityType: "product" as const,
    entityId: world.noteA.publicId,
    status: "active" as const,
    joiningReason: "",
    isIncludedInPlan: false,
    createdAt: clock.now(),
    updatedAt: clock.now(),
    ...values,
  };
  await runtime.db.insert(schema.learnerMemberships).values(row);
  return row;
}

/** A learner's community membership and the product its plan includes. */
async function addPlanAccess(
  runtime: Runtime,
  clock: Clock,
  world: World,
  schoolAccountId: string,
) {
  const parent = await addMembership(runtime, clock, world, {
    schoolAccountId,
    entityType: "community",
    entityId: "com_test",
  });
  return addMembership(runtime, clock, world, {
    schoolAccountId,
    paymentPlanId: "pln_test",
    isIncludedInPlan: true,
    parentMembershipId: parent.id,
  });
}

async function addCustomer(
  runtime: Runtime,
  clock: Clock,
  world: World,
  email: string,
) {
  const userId = uuidv7(clock);
  const accountId = uuidv7(clock);
  const membershipId = uuidv7(clock);
  const publicId = createPublicId("sca", clock);
  await runtime.db.insert(schema.user).values({
    id: userId,
    email,
    name: email,
    emailVerified: true,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });
  await runtime.db.insert(schema.schoolAccounts).values({
    id: accountId,
    publicId,
    schoolId: world.schoolA.id,
    userId,
    email,
    displayName: email,
    status: "active",
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });
  await addMembership(runtime, clock, world, {
    id: membershipId,
    schoolAccountId: accountId,
  });
  return { accountId, membershipId, publicId };
}

describe.serial("product customers", () => {
  it("lists school-scoped customers with an empty progress view", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/customers`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ items: [], total: 0, page: 1, limit: 25 });

    const wrongSchool = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/customers`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolB.publicId,
      },
    });
    expect(wrongSchool.status).toBe(404);

    const missingProgress = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/customers/cnt_missing/progress`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(missingProgress.status).toBe(404);

    await runtime.close();
  });

  it("shows whether each customer of a download has downloaded it", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const [product] = await runtime.db
      .update(schema.products)
      .set({ kind: "download" })
      .where(eq(schema.products.publicId, world.noteA.publicId))
      .returning({ id: schema.products.id });

    const downloader = await addCustomer(
      runtime,
      clock,
      world,
      "a-downloader@example.com",
    );
    const waiting = await addCustomer(runtime, clock, world, "b-waiting@example.com");
    // An unused link doesn't count; only a used one does.
    for (const [customer, consumed, digest] of [
      [downloader, true, "used"],
      [waiting, false, "unused"],
    ] as const) {
      await runtime.db.insert(schema.downloadLinks).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        membershipId: customer.membershipId,
        schoolAccountId: customer.accountId,
        productId: product!.id,
        tokenDigest: digest,
        expiresAt: new Date("2026-03-06T00:00:00.000Z"),
        consumed,
        createdAt: clock.now(),
      });
    }

    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}/customers`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(response.status).toBe(200);
    expect(
      (
        response.body as { items: Array<{ email: string; downloaded: boolean }> }
      ).items.map(({ email, downloaded }) => ({ email, downloaded })),
    ).toEqual([
      { email: "a-downloader@example.com", downloaded: true },
      { email: "b-waiting@example.com", downloaded: false },
    ]);

    await runtime.close();
  });

  it("says why access that comes from a community plan can't be removed here", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const customer = await addCustomer(
      runtime,
      clock,
      world,
      "plan-member@example.com",
    );
    const planAccess = await addPlanAccess(runtime, clock, world, customer.accountId);
    const removeAccess = () =>
      dispatch(runtime, {
        method: "POST",
        path: `/v1/products/${world.noteA.publicId}/customers/${customer.publicId}/remove-access`,
        headers: {
          cookie: world.owner.sessionCookie,
          "x-school-id": world.schoolA.publicId,
        },
        body: {},
      });

    // Their own access can be removed; what the plan gives can't.
    expect((await removeAccess()).status).toBe(200);
    const planOnly = await removeAccess();
    expect(planOnly.status).toBe(409);
    expect(planOnly.body).toMatchObject({
      code: "conflict",
      details: { reason: "access_from_community_plan" },
    });

    // The same for someone who never had the product directly.
    await runtime.db
      .delete(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, customer.membershipId));
    expect((await removeAccess()).body).toMatchObject({
      details: { reason: "access_from_community_plan" },
    });

    // Once the plan's access has ended there is nothing left to remove.
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired" })
      .where(eq(schema.learnerMemberships.id, planAccess.id));
    expect((await removeAccess()).status).toBe(404);

    await runtime.close();
  });

  it("counts a customer once on the products list, as the customers list does", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    // One person has the product twice: directly and through a plan.
    const both = await addCustomer(runtime, clock, world, "both@example.com");
    await addPlanAccess(runtime, clock, world, both.accountId);
    await addCustomer(runtime, clock, world, "direct@example.com");
    const get = async (path: string) =>
      (
        await dispatch(runtime, {
          method: "GET",
          path,
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
        })
      ).body;

    const customers = (await get(`/v1/products/${world.noteA.publicId}/customers`)) as {
      total: number;
    };
    const products = (await get("/v1/products")) as {
      items: Array<{ id: string; customers: number }>;
    };
    expect(customers.total).toBe(2);
    expect(
      products.items.find((item) => item.id === world.noteA.publicId)?.customers,
    ).toBe(2);

    // Leaving the checkout without paying doesn't make a customer.
    const unpaid = await addCustomer(runtime, clock, world, "unpaid@example.com");
    await runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "pending" })
      .where(eq(schema.learnerMemberships.id, unpaid.membershipId));
    const after = (await get("/v1/products")) as typeof products;
    expect(
      after.items.find((item) => item.id === world.noteA.publicId)?.customers,
    ).toBe(2);

    await runtime.close();
  });
});
