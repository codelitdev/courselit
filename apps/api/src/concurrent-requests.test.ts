import { describe, expect, it } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import type { AppDb } from "./types.js";

/**
 * The test database runs one transaction at a time, so a race inside a
 * transaction can't happen here. Those tests check the lock that prevents it
 * (`recorded`), or replay what the losing request gets (`losingTheRace`).
 */
async function setUp() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const school = world.schoolA.publicId;
  const owner = { cookie: world.owner.sessionCookie, "x-school-id": school };
  const send = (
    method: string,
    path: string,
    body?: unknown,
    options: { headers?: Record<string, string>; on?: Runtime } = {},
  ) =>
    dispatch(options.on ?? runtime, {
      method,
      path,
      headers: options.headers ?? owner,
      body,
    });
  const create = async (path: string, body: unknown) => {
    const response = await send("POST", path, body);
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const learner = async (email: string) => {
    const signedUp = await send(
      "POST",
      "/v1/learner/auth/sign-up",
      { schoolId: school, email, password: "learner-password-1", name: "Learner" },
      { headers: { "x-school-id": school } },
    );
    expect(signedUp.status).toBe(201);
    return {
      cookie: signedUp.headers?.["Set-Cookie"] as string,
      "x-school-id": school,
    };
  };
  /** A live course anyone can join, with one live lesson. */
  const liveCourse = async () => {
    const productId = await create("/v1/products", { title: "Live course" });
    await create(`/v1/products/${productId}/plans`, {
      name: "Free",
      kind: "free",
      amountMinor: 0,
    });
    const lessonId = await create(`/v1/products/${productId}/lessons`, {
      title: "Lesson",
      markdown: "Read this",
      status: "published",
    });
    const live = await send("PATCH", `/v1/products/${productId}`, {
      status: "published",
    });
    expect(live.status).toBe(200);
    return { productId, lessonId };
  };
  /** The runtime with its statements written to `queries`. */
  const recorded = () => {
    const queries: string[] = [];
    const db = drizzle(runtime.client as PGlite, {
      schema,
      logger: { logQuery: (query) => queries.push(query) },
    }) as unknown as AppDb;
    return { queries, on: { ...runtime, db } as Runtime };
  };
  /** The runtime, whose first transaction loses to another request's row. */
  const losingTheRace = (constraint: string, winner?: () => Promise<unknown>) => {
    let lost = false;
    const db = new Proxy(runtime.db, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "transaction" || lost) {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async () => {
          lost = true;
          await winner?.();
          throw Object.assign(new Error("Failed query"), {
            cause: { code: "23505", constraint },
          });
        };
      },
    });
    return { ...runtime, db } as Runtime;
  };
  return {
    runtime,
    world,
    owner,
    send,
    create,
    learner,
    liveCourse,
    recorded,
    losingTheRace,
  };
}

/** `lock` is taken before anything is written to `table`. */
function expectLockedBefore(queries: string[], lock: RegExp, table: string) {
  const locked = queries.findIndex((query) => lock.test(query));
  const written = queries.findIndex((query) =>
    query.startsWith(`insert into "${table}"`),
  );
  expect(locked).toBeGreaterThan(-1);
  expect(written).toBeGreaterThan(locked);
}

const reason = (response: { body?: unknown }) =>
  (response.body as { details?: { reason?: string } })?.details?.reason;

describe.serial("the same request sent several times at once", () => {
  it("creates a product once and calls the address taken for the others", async () => {
    const t = await setUp();
    try {
      const responses = await Promise.all(
        [1, 2, 3].map(() => t.send("POST", "/v1/products", { title: "Twin" })),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 409, 409,
      ]);
      expect(responses.map(reason).filter(Boolean)).toEqual([
        "slug_taken",
        "slug_taken",
      ]);
    } finally {
      await t.runtime.close();
    }
  });

  it("creates a contact once and returns it to the others", async () => {
    const t = await setUp();
    try {
      const responses = await Promise.all(
        [1, 2, 3].map(() =>
          t.send("POST", "/v1/contacts", { email: "twin@example.com" }),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 200, 201,
      ]);
      const ids = responses.map((response) => (response.body as { id: string }).id);
      expect(new Set(ids).size).toBe(1);
      const created = await t.runtime.db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.action, "contact.created"));
      expect(created).toHaveLength(1);
    } finally {
      await t.runtime.close();
    }
  });

  it("saves a reaction once", async () => {
    const t = await setUp();
    try {
      const headers = await t.learner("reactor@example.com");
      await t.runtime.db.update(schema.communities).set({ enabled: true });
      const [community] = await t.runtime.db
        .select()
        .from(schema.communities)
        .where(eq(schema.communities.schoolId, t.world.schoolA.id));
      const [account] = await t.runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "reactor@example.com"));
      const now = t.runtime.clock.now();
      await t.runtime.db.insert(schema.learnerMemberships).values({
        id: "99999999-9999-4999-8999-000000000001",
        publicId: "lrm_reactor",
        schoolId: t.world.schoolA.id,
        schoolAccountId: account!.id,
        entityType: "community",
        entityId: community!.publicId,
        status: "active",
        role: "post",
        joiningReason: "",
        createdAt: now,
        updatedAt: now,
      });
      const spaces = await t.send("GET", "/v1/spaces");
      const spaceId = (spaces.body as { items: { id: string }[] }).items[0]!.id;
      const post = await t.send(
        "POST",
        `/v1/learner/spaces/${spaceId}/posts`,
        { title: "Hello", content: "There" },
        { headers },
      );
      const responses = await Promise.all(
        [1, 2, 3].map(() =>
          t.send(
            "POST",
            `/v1/learner/communities/${community!.publicId}/reactions`,
            {
              entityType: "post",
              entityId: (post.body as { id: string }).id,
              emoji: "👍",
            },
            { headers },
          ),
        ),
      );
      for (const response of responses) {
        expect(response).toMatchObject({ status: 200, body: { active: true } });
      }
      expect(await t.runtime.db.select().from(schema.communityReactions)).toHaveLength(
        1,
      );
    } finally {
      await t.runtime.close();
    }
  });

  it("calls an invitation already sent when another request sent it", async () => {
    const t = await setUp();
    try {
      const invite = {
        email: "teammate@example.com",
        permissions: ["products:read"],
      };
      const lost = await t.send("POST", "/v1/school/team/invitations", invite, {
        on: t.losingTheRace("invitations_school_pending_email_uidx"),
      });
      expect(lost.status).toBe(409);
      expect(reason(lost)).toBe("already_invited");
      // Any other failure is still one.
      const failed = await t.send("POST", "/v1/school/team/invitations", invite, {
        on: t.losingTheRace("invitations_public_id_unique"),
      });
      expect(failed.status).toBe(500);
    } finally {
      await t.runtime.close();
    }
  });

  it("returns the membership another request created", async () => {
    const t = await setUp();
    try {
      const { productId } = await t.liveCourse();
      const headers = await t.learner("eager@example.com");
      const enrol = (on?: Runtime) =>
        t.send("POST", "/v1/learner/memberships", { productId }, { headers, on });
      let first: unknown;
      const second = await enrol(
        t.losingTheRace("learner_memberships_direct_entity_uidx", async () => {
          first = (await enrol()).body;
        }),
      );
      expect(second.status).toBe(201);
      expect(second.body).toEqual(first as object);
      const failed = await enrol(
        t.losingTheRace("learner_memberships_public_id_unique"),
      );
      expect(failed.status).toBe(500);
    } finally {
      await t.runtime.close();
    }
  });

  it("enrols a learner once when a free plan is checked out several times", async () => {
    const t = await setUp();
    try {
      const { productId } = await t.liveCourse();
      const plans = await t.send("GET", `/v1/products/${productId}/plans`);
      const planId = (plans.body as { items: { id: string }[] }).items[0]!.id;
      for (const [email, keys] of [
        ["same-key@example.com", ["one", "one", "one", "one"]],
        ["other-keys@example.com", ["a", "b", "c", "d"]],
      ] as const) {
        const headers = await t.learner(email);
        const responses = await Promise.all(
          keys.map((key) =>
            t.send(
              "POST",
              "/v1/learner/checkout",
              { planId },
              { headers: { ...headers, "idempotency-key": `${email}-${key}` } },
            ),
          ),
        );
        const statuses = responses.map((response) => response.status);
        expect(statuses).toContain(201);
        for (const response of responses) {
          if (response.status === 201) continue;
          expect(response.status).toBe(409);
          expect(["checkout_in_progress", "already_member"]).toContain(
            reason(response)!,
          );
        }
        const [account] = await t.runtime.db
          .select()
          .from(schema.schoolAccounts)
          .where(eq(schema.schoolAccounts.email, email));
        const memberships = await t.runtime.db
          .select()
          .from(schema.learnerMemberships)
          .where(eq(schema.learnerMemberships.schoolAccountId, account!.id));
        expect(memberships).toMatchObject([{ status: "active" }]);
      }
    } finally {
      await t.runtime.close();
    }
  });

  it("locks what a completed lesson and a new plan depend on", async () => {
    const t = await setUp();
    try {
      const { productId, lessonId } = await t.liveCourse();
      const headers = await t.learner("finisher@example.com");
      await t.send("POST", "/v1/learner/memberships", { productId }, { headers });
      const completion = t.recorded();
      const completed = await t.send(
        "POST",
        `/v1/learner/lessons/${lessonId}/complete`,
        {},
        { headers, on: completion.on },
      );
      expect(completed.status).toBe(200);
      expectLockedBefore(
        completion.queries,
        /from "learner_memberships" .* for no key update$/,
        "lesson_progress",
      );

      const other = await t.create("/v1/products", { title: "Other course" });
      const plan = t.recorded();
      const created = await t.send(
        "POST",
        `/v1/products/${other}/plans`,
        { name: "Free", kind: "free", amountMinor: 0 },
        { on: plan.on },
      );
      expect(created.status).toBe(201);
      expectLockedBefore(
        plan.queries,
        /from "products" .* for no key update$/,
        "storefront_plans",
      );
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("different lessons and sections created at once", () => {
  it("locks the product before taking a position", async () => {
    const t = await setUp();
    try {
      const productId = await t.create("/v1/products", { title: "Parallel" });
      for (const [kind, table] of [
        ["sections", "product_sections"],
        ["lessons", "lessons"],
      ] as const) {
        const { on, queries } = t.recorded();
        const created = await t.send(
          "POST",
          `/v1/products/${productId}/${kind}`,
          { title: "One" },
          { on },
        );
        expect(created.status).toBe(201);
        expectLockedBefore(queries, /from "products" .* for no key update$/, table);
      }
    } finally {
      await t.runtime.close();
    }
  });
});
