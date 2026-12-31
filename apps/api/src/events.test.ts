import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { runQueuedNotificationFanouts } from "./notification-fanout-jobs.js";
import {
  canAttendEvent,
  canManageEventAudience,
  type EventAccessFacts,
  liveMemberships,
  NO_STAFF_REACH,
  viewerEventAccessFacts,
} from "./event-access.js";
import { processEventReminders } from "./event-reminders.js";
import { toLearnerEventDto } from "./events.js";
import { collectLearnerData } from "./learner-data-export.js";
import { eraseLearnerAccount } from "./learner-erasure.js";
import { upsertLearnerMembership } from "./learner-memberships.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

const ZOOM = "https://zoom.us/j/1234567890";

function settableClock(start: string): Clock & { set(at: string): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(value: string) {
      at = new Date(value);
    },
  };
}

type Ev = {
  id: string;
  status: string;
  joinUrl: string | null;
  recordingUrl: string | null;
  rsvp: string | null;
  canRsvp: boolean;
  rsvpCounts: { going: number; notGoing: number };
};

async function setup() {
  const clock = settableClock("2026-03-01T00:00:00.000Z");
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const headers = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const admin = (
    method: string,
    path: string,
    body?: unknown,
    extra: Record<string, string> = headers,
  ) => dispatch(runtime, { method, path, headers: extra, body });

  const product = await admin("POST", "/v1/products", {
    kind: "course",
    title: "Cohort",
  });
  const productId = (product.body as { id: string }).id;
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  /** Puts the product or the community live, or takes it offline. */
  const setLive = async (what: "product" | "community", live: boolean) => {
    if (what === "product")
      await runtime.db
        .update(schema.products)
        .set({ status: live ? "published" : "draft" })
        .where(eq(schema.products.publicId, productId));
    else
      await runtime.db
        .update(schema.communities)
        .set({ enabled: live })
        .where(eq(schema.communities.id, community!.id));
  };
  await setLive("product", true);
  await setLive("community", true);
  const plan = async (publicId: string, id: string) => {
    await runtime.db.insert(schema.storefrontPlans).values({
      id,
      publicId,
      schoolId: world.schoolA.id,
      entityType: "community",
      entityId: community!.publicId,
      name: publicId,
      description: "",
      includedProducts: [],
      providerProductId: null,
      kind: "free",
      oneTimeAmount: null,
      emiAmount: null,
      emiTotalInstallments: null,
      subscriptionMonthlyAmount: null,
      subscriptionYearlyAmount: null,
      amountMinor: 0,
      billingInterval: null,
      installmentCount: null,
      status: "active",
      isDefault: false,
      createdBy: world.owner.id,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
  };
  await plan("pln_vip", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
  await plan("pln_basic", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");

  /** Signs a learner in to a school; returns their cookie and account id. */
  const learner = async (email: string, schoolPublicId = world.schoolA.publicId) => {
    const signedIn = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-in",
      headers: {},
      body: { email, schoolId: schoolPublicId },
    });
    const cookie = signedIn.headers?.["Set-Cookie"]?.split(";", 1)[0];
    if (!cookie) throw new Error("no_cookie");
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email));
    return { cookie, accountId: account!.id, account: account! };
  };
  const grant = (
    accountId: string,
    entityType: "product" | "community",
    entityId: string,
    paymentPlanId: string | null = null,
  ) =>
    upsertLearnerMembership(
      runtime.db,
      {
        schoolId: world.schoolA.id,
        schoolAccountId: accountId,
        entityType,
        entityId,
        status: "active",
        paymentPlanId,
        role: entityType === "community" ? "post" : null,
      },
      clock,
      { silent: true },
    );
  const asLearner = (cookie: string, method: string, path: string, body?: unknown) =>
    dispatch(runtime, { method, path, headers: { cookie }, body });
  const create = async (body: Record<string, unknown>, publish = true) => {
    const created = await admin("POST", "/v1/events", {
      title: "Office hours",
      startsAt: "2026-03-10T15:00:00Z",
      endsAt: "2026-03-10T16:00:00Z",
      timeZone: "Europe/Berlin",
      joinUrl: ZOOM,
      audience: "public",
      ...body,
    });
    expect(created.status).toBe(201);
    const id = (created.body as Ev).id;
    if (publish) {
      const published = await admin("POST", `/v1/events/${id}/publish`);
      expect(published.status).toBe(200);
    }
    return id;
  };
  return {
    runtime,
    world,
    clock,
    admin,
    productId,
    communityPublicId: community!.publicId,
    setLive,
    learner,
    grant,
    asLearner,
    create,
  };
}

async function outboxEmails(runtime: Runtime) {
  const rows = await runtime.db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
  return rows.map(
    (row) =>
      row.payload as {
        to: string;
        subject: string;
        idempotencyKey: string;
        fromName?: string;
        text: string;
      },
  );
}

// Calendar links are built from the school host; a local STOREFRONT_PORT would
// add a port to them, so run without one.
const originalStorefrontPort = process.env.STOREFRONT_PORT;
beforeAll(() => {
  delete process.env.STOREFRONT_PORT;
});
afterAll(() => {
  if (originalStorefrontPort === undefined) delete process.env.STOREFRONT_PORT;
  else process.env.STOREFRONT_PORT = originalStorefrontPort;
});

describe("event access rules", () => {
  const facts = (overrides: Partial<EventAccessFacts> = {}): EventAccessFacts => ({
    memberships: [],
    staff: NO_STAFF_REACH,
    communityPublicId: "com_1",
    ...overrides,
  });
  const member = (
    entityType: "product" | "community",
    entityId: string,
    paymentPlanId: string | null = null,
    status = "active",
  ) => ({ entityType, entityId, paymentPlanId, status });

  it("lets anyone attend a public event", () => {
    expect(
      canAttendEvent(
        { audience: "public", productPublicId: null, planPublicIds: [] },
        facts(),
      ),
    ).toBe(true);
  });

  it("lets only a product's active learners attend its events", () => {
    const rule = {
      audience: "product" as const,
      productPublicId: "prd_1",
      planPublicIds: [],
    };
    expect(canAttendEvent(rule, facts())).toBe(false);
    expect(
      canAttendEvent(rule, facts({ memberships: [member("product", "prd_1")] })),
    ).toBe(true);
    expect(
      canAttendEvent(rule, facts({ memberships: [member("product", "prd_2")] })),
    ).toBe(false);
    expect(
      canAttendEvent(
        rule,
        facts({ memberships: [member("product", "prd_1", null, "expired")] }),
      ),
    ).toBe(false);
    expect(
      canAttendEvent(rule, facts({ staff: { products: true, community: false } })),
    ).toBe(true);
  });

  it("lets community members attend, limited to the named plans when there are any", () => {
    const all = {
      audience: "community" as const,
      productPublicId: null,
      planPublicIds: [],
    };
    const vip = { ...all, planPublicIds: ["pln_vip"] };
    const basicMember = facts({
      memberships: [member("community", "com_1", "pln_basic")],
    });
    expect(canAttendEvent(all, facts())).toBe(false);
    expect(canAttendEvent(all, basicMember)).toBe(true);
    expect(canAttendEvent(vip, basicMember)).toBe(false);
    expect(
      canAttendEvent(
        vip,
        facts({ memberships: [member("community", "com_1", "pln_vip")] }),
      ),
    ).toBe(true);
    expect(
      canAttendEvent(
        all,
        facts({ memberships: [member("community", "com_1", null, "pending")] }),
      ),
    ).toBe(false);
    // Another school's community never counts.
    expect(
      canAttendEvent(all, facts({ memberships: [member("community", "com_2")] })),
    ).toBe(false);
    expect(
      canAttendEvent(vip, facts({ staff: { products: false, community: true } })),
    ).toBe(true);
  });

  it("counts memberships only of what is live", () => {
    const course = member("product", "prd_1");
    const community = member("community", "com_1");
    const live = (products: string[], communities: string[]) =>
      liveMemberships([course, community], {
        productPublicIds: new Set(products),
        communityPublicIds: new Set(communities),
      });
    expect(live(["prd_1"], ["com_1"])).toEqual([course, community]);
    expect(live(["prd_1"], [])).toEqual([course]);
    expect(live([], ["com_1"])).toEqual([community]);
    expect(live(["prd_2"], ["com_2"])).toEqual([]);
  });

  it("gives the join link and recording to signed-in attendees only", () => {
    const row = {
      id: "00000000-0000-4000-8000-000000000001",
      publicId: "evt_open",
      schoolId: "00000000-0000-4000-8000-000000000002",
      title: "Monthly QnA",
      description: "",
      startsAt: new Date("2026-03-10T15:00:00Z"),
      endsAt: new Date("2026-03-10T16:00:00Z"),
      timeZone: "UTC",
      joinUrl: ZOOM,
      recordingUrl: "https://youtu.be/rec",
      status: "published",
      audience: "public",
      productId: null,
      createdBy: "user",
      publishedAt: null,
      cancelledAt: null,
      createdAt: new Date("2026-03-01T00:00:00Z"),
      updatedAt: new Date("2026-03-01T00:00:00Z"),
    } as Parameters<typeof toLearnerEventDto>[0];
    const view = (
      overrides: Partial<{ canAttend: boolean; signedIn: boolean; now: string }>,
      eventOverrides: Partial<typeof row> = {},
    ) =>
      toLearnerEventDto(
        { ...row, ...eventOverrides },
        {
          product: null,
          canAttend: overrides.canAttend ?? true,
          signedIn: overrides.signedIn ?? true,
          rsvp: null,
          now: new Date(overrides.now ?? "2026-03-10T15:10:00Z"),
          siteOrigin: "https://school.example",
        },
      );

    expect(view({})).toMatchObject({ joinUrl: ZOOM, signInToJoin: false });
    expect(view({ signedIn: false })).toMatchObject({
      joinUrl: null,
      signInToJoin: true,
      recordingUrl: null,
      signInToWatch: false,
    });
    // Before the window, a visitor is still told to sign in.
    expect(view({ signedIn: false, now: "2026-03-01T00:00:00Z" })).toMatchObject({
      joinUrl: null,
      signInToJoin: true,
    });
    // Nothing to sign in for: no link, no access, or a cancelled event.
    expect(view({ signedIn: false }, { joinUrl: null }).signInToJoin).toBe(false);
    expect(view({ signedIn: false, canAttend: false }).signInToJoin).toBe(false);
    expect(view({ signedIn: false }, { status: "cancelled" }).signInToJoin).toBe(false);
    // Once over: the recording for signed-in attendees, a prompt for visitors.
    const after = "2026-03-10T16:00:00Z";
    expect(view({ now: after })).toMatchObject({
      joinUrl: null,
      signInToJoin: false,
      recordingUrl: "https://youtu.be/rec",
      signInToWatch: false,
    });
    expect(view({ signedIn: false, now: after })).toMatchObject({
      recordingUrl: null,
      signInToWatch: true,
      signInToJoin: false,
    });
    expect(
      view({ signedIn: false, now: after }, { recordingUrl: null }).signInToWatch,
    ).toBe(false);
  });

  it("lets the team manage the audiences their permissions cover", () => {
    const products = new Set(["products:read", "products:write"]);
    const community = new Set(["communities:read"]);
    expect(canManageEventAudience(products, "product", "write")).toBe(true);
    expect(canManageEventAudience(products, "public", "write")).toBe(true);
    expect(canManageEventAudience(products, "community", "read")).toBe(false);
    expect(canManageEventAudience(community, "community", "read")).toBe(true);
    expect(canManageEventAudience(community, "community", "write")).toBe(false);
    expect(canManageEventAudience(community, "public", "read")).toBe(true);
  });
});

describe.serial("scheduled events", () => {
  it("creates, validates, publishes and lists events for the team", async () => {
    const { runtime, admin, productId, create } = await setup();
    try {
      const bad = await admin("POST", "/v1/events", {
        title: "Backwards",
        startsAt: "2026-03-10T15:00:00Z",
        endsAt: "2026-03-10T14:00:00Z",
        timeZone: "Europe/Berlin",
        audience: "public",
      });
      expect(bad.status).toBe(400);
      expect(bad.body).toMatchObject({ details: { reason: "ends_before_start" } });
      const badZone = await admin("POST", "/v1/events", {
        title: "Zone",
        startsAt: "2026-03-10T15:00:00Z",
        endsAt: "2026-03-10T16:00:00Z",
        timeZone: "Mars/Olympus",
        audience: "public",
      });
      expect(badZone.status).toBe(400);
      const noProduct = await admin("POST", "/v1/events", {
        title: "Course call",
        startsAt: "2026-03-10T15:00:00Z",
        endsAt: "2026-03-10T16:00:00Z",
        timeZone: "UTC",
        audience: "product",
      });
      expect(noProduct.body).toMatchObject({ details: { reason: "product_required" } });
      const badPlan = await admin("POST", "/v1/events", {
        title: "VIP",
        startsAt: "2026-03-10T15:00:00Z",
        endsAt: "2026-03-10T16:00:00Z",
        timeZone: "UTC",
        audience: "community",
        communityPlanIds: ["pln_missing"],
      });
      expect(badPlan.body).toMatchObject({
        details: { reason: "invalid_community_plan" },
      });

      const draftId = await create({ title: "Draft call" }, false);
      const draft = await admin("GET", `/v1/events/${draftId}`);
      expect(draft.body).toMatchObject({
        status: "draft",
        startsAt: "2026-03-10T15:00:00.000Z",
        timeZone: "Europe/Berlin",
        rsvpCounts: { going: 0, notGoing: 0 },
      });
      const productEvent = await create({
        title: "Cohort call",
        audience: "product",
        productId,
      });
      const vipEvent = await create({
        audience: "community",
        communityPlanIds: ["pln_vip"],
        startsAt: "2026-02-01T15:00:00Z",
        endsAt: "2026-02-01T16:00:00Z",
      });

      const upcoming = await admin("GET", "/v1/events?when=upcoming");
      expect((upcoming.body as { items: Ev[] }).items.map((e) => e.id).sort()).toEqual(
        [draftId, productEvent].sort(),
      );
      const past = await admin("GET", "/v1/events?when=past");
      expect(
        (past.body as { items: Array<Ev & { communityPlanIds: string[] }> }).items,
      ).toEqual([
        expect.objectContaining({ id: vipEvent, communityPlanIds: ["pln_vip"] }),
      ]);
      const byProduct = await admin("GET", `/v1/events?productId=${productId}`);
      expect((byProduct.body as { items: Ev[] }).items.map((e) => e.id)).toEqual([
        productEvent,
      ]);

      const paged = await admin("GET", "/v1/events?limit=1");
      const first = paged.body as { items: Ev[]; nextCursor: string };
      expect(first.items).toHaveLength(1);
      const second = await admin(
        "GET",
        `/v1/events?limit=1&cursor=${first.nextCursor}`,
      );
      expect((second.body as { items: Ev[] }).items[0]!.id).not.toBe(
        first.items[0]!.id,
      );

      // Publishing twice is harmless; a draft can't be cancelled.
      expect((await admin("POST", `/v1/events/${productEvent}/publish`)).status).toBe(
        200,
      );
      const cancelDraft = await admin("POST", `/v1/events/${draftId}/cancel`);
      expect(cancelDraft.body).toMatchObject({
        details: { reason: "event_not_published" },
      });

      const updated = await admin("PATCH", `/v1/events/${draftId}`, {
        audience: "community",
        recordingUrl: "https://youtu.be/abc",
      });
      expect(updated.body).toMatchObject({
        audience: "community",
        productId: null,
        communityPlanIds: [],
        recordingUrl: "https://youtu.be/abc",
      });
      const longEvent = await admin("PATCH", `/v1/events/${draftId}`, {
        endsAt: "2026-04-30T00:00:00Z",
      });
      expect(longEvent.body).toMatchObject({ details: { reason: "too_long" } });

      const deleted = await admin("DELETE", `/v1/events/${draftId}`);
      expect(deleted.body).toEqual({ id: draftId });
      expect((await admin("GET", `/v1/events/${draftId}`)).status).toBe(404);

      const audit = await runtime.db
        .select({ action: schema.auditEvents.action })
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.resourceType, "event"));
      expect(audit.map((row) => row.action)).toEqual(
        expect.arrayContaining([
          "event.created",
          "event.published",
          "event.updated",
          "event.deleted",
        ]),
      );
    } finally {
      await runtime.close();
    }
  });

  it("limits the team to the audiences their permissions cover, and keeps schools apart", async () => {
    const { runtime, world, admin, productId, create } = await setup();
    try {
      const communityEvent = await create({ audience: "community" });
      const productEvent = await create({ audience: "product", productId });
      const key = async (permissions: string[]) => {
        const created = await admin("POST", "/v1/api-keys", {
          name: permissions.join(" ") || "none",
          permissions,
        });
        const raw = (created.body as { key: string }).key;
        return { "x-api-key": raw };
      };
      const products = await key(["products:read", "products:write"]);
      const listed = await admin("GET", "/v1/events", undefined, products);
      expect((listed.body as { items: Ev[] }).items.map((e) => e.id)).toEqual([
        productEvent,
      ]);
      expect(
        (await admin("GET", `/v1/events/${communityEvent}`, undefined, products))
          .status,
      ).toBe(403);
      expect(
        (
          await admin(
            "POST",
            `/v1/events/${communityEvent}/cancel`,
            undefined,
            products,
          )
        ).status,
      ).toBe(403);
      const communityCreate = await admin(
        "POST",
        "/v1/events",
        {
          title: "Not mine",
          startsAt: "2026-03-10T15:00:00Z",
          endsAt: "2026-03-10T16:00:00Z",
          timeZone: "UTC",
          audience: "community",
        },
        products,
      );
      expect(communityCreate.status).toBe(403);
      // Moving a product event to the community needs community permissions too.
      const moved = await admin(
        "PATCH",
        `/v1/events/${productEvent}`,
        { audience: "community" },
        products,
      );
      expect(moved.status).toBe(403);

      const contactsOnly = await key(["contacts:read"]);
      expect((await admin("GET", "/v1/events", undefined, contactsOnly)).status).toBe(
        403,
      );

      // School B's team sees none of school A's events.
      const otherSchool = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolB.publicId,
      };
      expect(
        (await admin("GET", `/v1/events/${productEvent}`, undefined, otherSchool))
          .status,
      ).toBe(404);
      expect(
        (
          (await admin("GET", "/v1/events", undefined, otherSchool)).body as {
            items: Ev[];
          }
        ).items,
      ).toEqual([]);
      const outsider = {
        cookie: world.outsider.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      expect((await admin("GET", "/v1/events", undefined, outsider)).status).toBe(403);
    } finally {
      await runtime.close();
    }
  });

  it("shows each learner only the events they may attend, and visitors only public ones", async () => {
    const {
      runtime,
      world,
      productId,
      communityPublicId,
      learner,
      grant,
      asLearner,
      create,
    } = await setup();
    try {
      const publicEvent = await create({ title: "Open webinar" });
      const productEvent = await create({
        title: "Cohort call",
        audience: "product",
        productId,
      });
      const communityEvent = await create({
        title: "Community AMA",
        audience: "community",
      });
      const vipEvent = await create({
        title: "VIP circle",
        audience: "community",
        communityPlanIds: ["pln_vip"],
      });
      const draft = await create({ title: "Not yet" }, false);

      const buyer = await learner("buyer@example.com");
      await grant(buyer.accountId, "product", productId);
      const basic = await learner("basic@example.com");
      await grant(basic.accountId, "community", communityPublicId, "pln_basic");
      const vip = await learner("vip@example.com");
      await grant(vip.accountId, "community", communityPublicId, "pln_vip");
      const nobody = await learner("nobody@example.com");

      // Same start times, so compare without order.
      const ids = async (cookie: string, query = "") =>
        (
          (await asLearner(cookie, "GET", `/v1/learner/events${query}`)).body as {
            items: Ev[];
          }
        ).items
          .map((e) => e.id)
          .sort();
      const sorted = (...list: string[]) => list.sort();
      expect(await ids(buyer.cookie)).toEqual(sorted(publicEvent, productEvent));
      expect(await ids(basic.cookie)).toEqual(sorted(publicEvent, communityEvent));
      expect(await ids(vip.cookie)).toEqual(
        sorted(publicEvent, communityEvent, vipEvent),
      );
      expect(await ids(nobody.cookie)).toEqual([publicEvent]);
      expect(await ids(buyer.cookie, `?productId=${productId}`)).toEqual([
        productEvent,
      ]);
      expect(await ids(vip.cookie, "?audience=community")).toEqual(
        sorted(communityEvent, vipEvent),
      );
      // The community feed lists community events and the public ones members may attend.
      expect(await ids(vip.cookie, "?audience=community,public")).toEqual(
        sorted(publicEvent, communityEvent, vipEvent),
      );
      expect(await ids(buyer.cookie, "?audience=community,public")).toEqual([
        publicEvent,
      ]);
      expect(
        (await asLearner(vip.cookie, "GET", "/v1/learner/events?audience=everyone"))
          .status,
      ).toBe(400);

      expect(
        (await asLearner(nobody.cookie, "GET", `/v1/learner/events/${productEvent}`))
          .status,
      ).toBe(404);
      expect(
        (await asLearner(basic.cookie, "GET", `/v1/learner/events/${vipEvent}`)).status,
      ).toBe(404);
      expect(
        (await asLearner(buyer.cookie, "GET", `/v1/learner/events/${draft}`)).status,
      ).toBe(404);

      // Visitors see public events only.
      const site = `/v1/public/${world.schoolA.publicId}/events`;
      const visitor = await dispatch(runtime, {
        method: "GET",
        path: site,
        headers: {},
      });
      expect((visitor.body as { items: Ev[] }).items.map((e) => e.id)).toEqual([
        publicEvent,
      ]);
      expect(
        (
          await dispatch(runtime, {
            method: "GET",
            path: `${site}/${productEvent}`,
            headers: {},
          })
        ).status,
      ).toBe(404);

      // Another school's learner and site see nothing of school A.
      const elsewhere = await learner("buyer-b@example.com", world.schoolB.publicId);
      expect(await ids(elsewhere.cookie)).toEqual([]);
      expect(
        (await asLearner(elsewhere.cookie, "GET", `/v1/learner/events/${publicEvent}`))
          .status,
      ).toBe(404);
      const siteB = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolB.publicId}/events/${publicEvent}`,
        headers: {},
      });
      expect(siteB.status).toBe(404);

      // A membership that ends takes the event away.
      await runtime.db
        .update(schema.learnerMemberships)
        .set({ status: "expired" })
        .where(eq(schema.learnerMemberships.schoolAccountId, buyer.accountId));
      expect(await ids(buyer.cookie)).toEqual([publicEvent]);
    } finally {
      await runtime.close();
    }
  });

  it("closes a product's and the community's events to learners while it is offline", async () => {
    const {
      runtime,
      world,
      clock,
      admin,
      productId,
      communityPublicId,
      setLive,
      learner,
      grant,
      asLearner,
      create,
    } = await setup();
    try {
      const events = {
        product: await create({ audience: "product", productId }),
        community: await create({ audience: "community" }),
        open: await create({}),
      };
      const email = "both@example.com";
      const { accountId } = await learner(email);
      await grant(accountId, "product", productId);
      await grant(accountId, "community", communityPublicId, "pln_basic");
      // Signs in again each time: the clock moves past the session's lifetime.
      const as = async (method: string, path: string, body?: unknown) =>
        asLearner((await learner(email)).cookie, method, `/v1/learner/events${path}`, body);
      const listed = async () =>
        ((await as("GET", "")).body as { items: Ev[] }).items.map((e) => e.id).sort();
      const all = Object.values(events).sort();
      const going = { response: "going" };
      for (const id of all) expect((await as("PUT", `/${id}/rsvp`, going)).status).toBe(200);
      expect(await listed()).toEqual(all);

      clock.set("2026-03-10T14:50:00.000Z");
      for (const what of ["product", "community"] as const) {
        const id = events[what];
        const [event] = await runtime.db
          .select()
          .from(schema.events)
          .where(eq(schema.events.publicId, id));
        const reminded = async () => {
          const [rsvp] = await runtime.db
            .select()
            .from(schema.eventRsvps)
            .where(eq(schema.eventRsvps.eventId, event!.id));
          return rsvp!.reminder1hSentAt !== null;
        };
        expect(((await as("GET", `/${id}`)).body as Ev).joinUrl).toBe(ZOOM);
        await setLive(what, false);
        expect(await listed()).toEqual(all.filter((other) => other !== id));
        expect((await as("GET", `/${id}`)).status).toBe(404);
        expect((await as("PUT", `/${id}/rsvp`, going)).status).toBe(404);
        expect((await as("GET", `/${events.open}`)).status).toBe(200);
        // The team still sees it.
        expect((await admin("GET", `/v1/events/${id}`)).status).toBe(200);
        const [owner] = await runtime.db
          .select({ accountId: schema.memberships.schoolAccountId })
          .from(schema.memberships)
          .where(eq(schema.memberships.schoolId, world.schoolA.id));
        const facts = await viewerEventAccessFacts(runtime.db, world.schoolA.id, {
          schoolAccountId: owner!.accountId!,
          authenticationMethod: "email",
        });
        expect(
          canAttendEvent(
            {
              audience: what,
              productPublicId: what === "product" ? productId : null,
              planPublicIds: [],
            },
            facts,
          ),
        ).toBe(true);

        // No reminder goes out while it is offline; it does once live again.
        await runtime.db
          .update(schema.eventRsvps)
          .set({ reminder1hSentAt: null })
          .where(eq(schema.eventRsvps.eventId, event!.id));
        await processEventReminders(runtime.db, clock);
        expect(await reminded()).toBe(false);
        await setLive(what, true);
        expect((await as("GET", `/${id}`)).body).toMatchObject({
          rsvp: "going",
          joinUrl: ZOOM,
        });
        await processEventReminders(runtime.db, clock);
        expect(await reminded()).toBe(true);
      }
    } finally {
      await runtime.close();
    }
  }, 60_000);

  it("gives the join link only in its window and the recording after the end", async () => {
    const {
      runtime,
      world,
      clock,
      admin,
      productId,
      learner,
      grant,
      asLearner,
      create,
    } = await setup();
    try {
      const id = await create({ audience: "product", productId });
      await admin("PATCH", `/v1/events/${id}`, {
        recordingUrl: "https://youtu.be/rec",
      });
      const buyer = await learner("buyer@example.com");
      await grant(buyer.accountId, "product", productId);
      // Signs in again each time: the clock moves past the session's lifetime.
      const view = async () =>
        (
          await asLearner(
            (
              await learner("buyer@example.com")
            ).cookie,
            "GET",
            `/v1/learner/events/${id}`,
          )
        ).body as Ev & { joinOpensAt: string };

      clock.set("2026-03-10T14:44:00.000Z");
      expect(await view()).toMatchObject({
        joinUrl: null,
        joinOpensAt: "2026-03-10T14:45:00.000Z",
        recordingUrl: null,
      });
      clock.set("2026-03-10T14:45:00.000Z");
      expect((await view()).joinUrl).toBe(ZOOM);
      clock.set("2026-03-10T15:59:59.000Z");
      expect((await view()).joinUrl).toBe(ZOOM);
      clock.set("2026-03-10T16:00:00.000Z");
      expect(await view()).toMatchObject({
        joinUrl: null,
        recordingUrl: "https://youtu.be/rec",
      });

      // The public site gives a public event's link and recording to signed-in
      // people only, in the window only; visitors are told to sign in.
      const publicId = await create({
        startsAt: "2026-03-20T15:00:00Z",
        endsAt: "2026-03-20T16:00:00Z",
      });
      await admin("PATCH", `/v1/events/${publicId}`, {
        recordingUrl: "https://youtu.be/open",
      });
      const sitePath = `/v1/public/${world.schoolA.publicId}/events/${publicId}`;
      const visitor = () =>
        dispatch(runtime, { method: "GET", path: sitePath, headers: {} });
      const signedInVisitor = async () =>
        (
          await asLearner(
            (
              await learner("someone@example.com")
            ).cookie,
            "GET",
            sitePath,
          )
        ).body;
      expect((await visitor()).body).toMatchObject({
        joinUrl: null,
        signInToJoin: true,
        recordingUrl: null,
        signInToWatch: false,
      });
      clock.set("2026-03-20T15:10:00.000Z");
      expect((await visitor()).body).toMatchObject({
        joinUrl: null,
        signInToJoin: true,
        canRsvp: false,
        rsvp: null,
      });
      expect(JSON.stringify((await visitor()).body)).not.toContain(ZOOM);
      expect(await signedInVisitor()).toMatchObject({
        joinUrl: ZOOM,
        signInToJoin: false,
      });
      const list = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/events`,
        headers: {},
      });
      expect(JSON.stringify(list.body)).not.toContain(ZOOM);

      clock.set("2026-03-20T16:00:00.000Z");
      expect((await visitor()).body).toMatchObject({
        joinUrl: null,
        signInToJoin: false,
        recordingUrl: null,
        signInToWatch: true,
      });
      expect(JSON.stringify((await visitor()).body)).not.toContain("youtu.be/open");
      expect(await signedInVisitor()).toMatchObject({
        recordingUrl: "https://youtu.be/open",
        signInToWatch: false,
      });

      // A cancelled event never gives the link, nor asks to sign in for it.
      clock.set("2026-03-20T15:10:00.000Z");
      await admin("POST", `/v1/events/${publicId}/cancel`);
      expect((await visitor()).body).toMatchObject({
        status: "cancelled",
        joinUrl: null,
        signInToJoin: false,
      });
    } finally {
      await runtime.close();
    }
  });

  it("records RSVPs, counts them, and lists them for the team", async () => {
    const { runtime, clock, admin, productId, learner, grant, asLearner, create } =
      await setup();
    try {
      const id = await create({ audience: "product", productId });
      const buyer = await learner("buyer@example.com");
      await grant(buyer.accountId, "product", productId);
      const other = await learner("other@example.com");
      await grant(other.accountId, "product", productId);
      const nobody = await learner("nobody@example.com");

      const going = await asLearner(
        buyer.cookie,
        "PUT",
        `/v1/learner/events/${id}/rsvp`,
        {
          response: "going",
        },
      );
      expect(going.body).toMatchObject({ rsvp: "going", canRsvp: true });
      await asLearner(other.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "not_going",
      });
      const denied = await asLearner(
        nobody.cookie,
        "PUT",
        `/v1/learner/events/${id}/rsvp`,
        {
          response: "going",
        },
      );
      expect(denied.status).toBe(404);
      const invalid = await asLearner(
        buyer.cookie,
        "PUT",
        `/v1/learner/events/${id}/rsvp`,
        {
          response: "maybe",
        },
      );
      expect(invalid.status).toBe(400);

      expect((await admin("GET", `/v1/events/${id}`)).body).toMatchObject({
        rsvpCounts: { going: 1, notGoing: 1 },
      });
      const rsvps = await admin("GET", `/v1/events/${id}/rsvps?response=going`);
      expect((rsvps.body as { items: unknown[] }).items).toEqual([
        expect.objectContaining({
          contactId: buyer.account.publicId,
          email: "buyer@example.com",
          response: "going",
        }),
      ]);

      // Answering going again keeps the original time; switching restarts it.
      const since = async () =>
        (
          await runtime.db
            .select({ goingSince: schema.eventRsvps.goingSince })
            .from(schema.eventRsvps)
            .where(eq(schema.eventRsvps.schoolAccountId, buyer.accountId))
        )[0]!.goingSince;
      const firstSince = await since();
      clock.set("2026-03-02T00:00:00.000Z");
      await asLearner(buyer.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "going",
      });
      expect(await since()).toEqual(firstSince);
      await asLearner(buyer.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "not_going",
      });
      expect(await since()).toBeNull();
      await asLearner(buyer.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "going",
      });
      expect(await since()).toEqual(new Date("2026-03-02T00:00:00.000Z"));

      // No answers once it has ended.
      clock.set("2026-03-10T16:00:00.000Z");
      const again = await learner("buyer@example.com");
      const late = await asLearner(
        again.cookie,
        "PUT",
        `/v1/learner/events/${id}/rsvp`,
        {
          response: "not_going",
        },
      );
      expect(late.body).toMatchObject({ details: { reason: "event_ended" } });
    } finally {
      await runtime.close();
    }
  });

  it("serves calendar files to people who may attend", async () => {
    const { runtime, world, productId, learner, grant, asLearner, create } =
      await setup();
    try {
      const productEvent = await create({
        title: "Cohort call",
        audience: "product",
        productId,
      });
      const publicEvent = await create({ title: "Open webinar" });
      const buyer = await learner("buyer@example.com");
      await grant(buyer.accountId, "product", productId);
      const file = await asLearner(
        buyer.cookie,
        "GET",
        `/v1/learner/events/${productEvent}/calendar`,
      );
      const body = file.body as {
        fileName: string;
        contentType: string;
        content: string;
      };
      expect(body.fileName).toBe("cohort-call.ics");
      expect(body.contentType).toBe("text/calendar");
      expect(body.content).toContain("DTSTART:20260310T150000Z");
      expect(body.content.replace(/\r\n /g, "")).toContain(
        `URL:https://school-a.courselit.app/dashboard/events/${productEvent}\r\n`,
      );
      expect(body.content).not.toContain(ZOOM);

      const nobody = await learner("nobody@example.com");
      expect(
        (
          await asLearner(
            nobody.cookie,
            "GET",
            `/v1/learner/events/${productEvent}/calendar`,
          )
        ).status,
      ).toBe(404);
      const site = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/events/${publicEvent}/calendar`,
        headers: {},
      });
      expect(
        (site.body as { content: string }).content.replace(/\r\n /g, ""),
      ).toContain(`URL:https://school-a.courselit.app/events/${publicEvent}\r\n`);
    } finally {
      await runtime.close();
    }
  });

  it("emails reminders a day and an hour ahead, once each, only to attendees with access", async () => {
    const { runtime, clock, admin, productId, learner, grant, asLearner, create } =
      await setup();
    try {
      const id = await create({ title: "Cohort call", audience: "product", productId });
      const early = await learner("early@example.com");
      const late = await learner("late@example.com");
      const declined = await learner("declined@example.com");
      const lapsed = await learner("lapsed@example.com");
      for (const person of [early, late, declined, lapsed]) {
        await grant(person.accountId, "product", productId);
      }
      const rsvp = (cookie: string, response: string) =>
        asLearner(cookie, "PUT", `/v1/learner/events/${id}/rsvp`, { response });
      await rsvp(early.cookie, "going");
      await rsvp(declined.cookie, "not_going");
      await rsvp(lapsed.cookie, "going");
      await runtime.db
        .update(schema.learnerMemberships)
        .set({ status: "expired" })
        .where(eq(schema.learnerMemberships.schoolAccountId, lapsed.accountId));

      // Too early for anything.
      clock.set("2026-03-09T14:00:00.000Z");
      expect(await processEventReminders(runtime.db, clock)).toBe(0);

      // A day ahead: only the early attendee; two workers at once send it once.
      clock.set("2026-03-09T15:00:00.000Z");
      const runs = await Promise.all([
        processEventReminders(runtime.db, clock),
        processEventReminders(runtime.db, clock),
      ]);
      expect(runs[0]! + runs[1]!).toBe(1);
      expect(await processEventReminders(runtime.db, clock)).toBe(0);
      let emails = await outboxEmails(runtime);
      expect(emails.map((e) => e.to)).toEqual(["early@example.com"]);
      expect(emails[0]).toMatchObject({
        subject: "Reminder: Cohort call | School A",
        fromName: "School A",
      });
      expect(emails[0]!.text).toContain("Europe/Berlin");
      expect(emails[0]!.text).not.toContain(ZOOM);

      // Someone who says yes after the day-before time only gets the hour-before email.
      clock.set("2026-03-10T10:00:00.000Z");
      const lateAgain = await learner("late@example.com");
      await rsvp(lateAgain.cookie, "going");
      expect(await processEventReminders(runtime.db, clock)).toBe(0);
      clock.set("2026-03-10T14:00:00.000Z");
      expect(await processEventReminders(runtime.db, clock)).toBe(2);
      expect(await processEventReminders(runtime.db, clock)).toBe(0);
      emails = await outboxEmails(runtime);
      expect(emails.map((e) => e.to).sort()).toEqual([
        "early@example.com",
        "early@example.com",
        "late@example.com",
      ]);
      expect(new Set(emails.map((e) => e.idempotencyKey)).size).toBe(3);

      // Moving the event sends reminders again for the new time.
      await admin("PATCH", `/v1/events/${id}`, {
        startsAt: "2026-03-12T15:00:00Z",
        endsAt: "2026-03-12T16:00:00Z",
      });
      clock.set("2026-03-12T14:00:00.000Z");
      expect(await processEventReminders(runtime.db, clock)).toBe(2);
      // Not for drafts or cancelled events.
      await admin("POST", `/v1/events/${id}/cancel`);
      await admin("PATCH", `/v1/events/${id}`, {
        startsAt: "2026-03-13T15:00:00Z",
        endsAt: "2026-03-13T16:00:00Z",
      });
      clock.set("2026-03-13T14:30:00.000Z");
      const before = (await outboxEmails(runtime)).length;
      expect(await processEventReminders(runtime.db, clock)).toBe(0);
      expect((await outboxEmails(runtime)).length).toBe(before);
    } finally {
      await runtime.close();
    }
  });

  it("emails attendees who are going when a published event is cancelled, once", async () => {
    const { runtime, clock, admin, productId, learner, grant, asLearner, create } =
      await setup();
    try {
      const id = await create({ title: "Cohort call", audience: "product", productId });
      const going = await learner("going@example.com");
      const declined = await learner("declined@example.com");
      for (const person of [going, declined])
        await grant(person.accountId, "product", productId);
      await asLearner(going.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "going",
      });
      await asLearner(declined.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "not_going",
      });

      const cancelled = await admin("POST", `/v1/events/${id}/cancel`);
      expect(cancelled.body).toMatchObject({ status: "cancelled" });
      const again = await admin("POST", `/v1/events/${id}/cancel`);
      expect(again.body).toMatchObject({ details: { reason: "event_cancelled" } });
      // The worker sends them; cancelling only queues the job.
      expect(await outboxEmails(runtime)).toEqual([]);
      expect(await runQueuedNotificationFanouts(runtime.db, clock)).toBe(1);
      const emails = await outboxEmails(runtime);
      expect(emails).toEqual([
        expect.objectContaining({
          to: "going@example.com",
          subject: "Cancelled: Cohort call | School A",
          fromName: "School A",
        }),
      ]);
      // Learners still see it, marked cancelled, and can no longer answer.
      const view = await asLearner(going.cookie, "GET", `/v1/learner/events/${id}`);
      expect(view.body).toMatchObject({
        status: "cancelled",
        canRsvp: false,
        rsvp: "going",
      });
      const answer = await asLearner(
        going.cookie,
        "PUT",
        `/v1/learner/events/${id}/rsvp`,
        {
          response: "not_going",
        },
      );
      expect(answer.body).toMatchObject({ details: { reason: "event_cancelled" } });
      expect((await admin("POST", `/v1/events/${id}/publish`)).status).toBe(400);

      // Cancelling an event that is already over emails nobody.
      const pastId = await create({
        title: "Old call",
        audience: "product",
        productId,
      });
      await asLearner(going.cookie, "PUT", `/v1/learner/events/${pastId}/rsvp`, {
        response: "going",
      });
      clock.set("2026-03-11T00:00:00.000Z");
      await admin("POST", `/v1/events/${pastId}/cancel`);
      expect(await runQueuedNotificationFanouts(runtime.db, clock)).toBe(0);
      expect(await outboxEmails(runtime)).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("exports a learner's RSVPs and erases them with the account", async () => {
    const { runtime, world, clock, learner, asLearner, create } = await setup();
    try {
      const id = await create({ title: "Open webinar" });
      const person = await learner("person@example.com");
      await asLearner(person.cookie, "PUT", `/v1/learner/events/${id}/rsvp`, {
        response: "going",
      });
      const data = await collectLearnerData(
        runtime.db,
        { schoolId: world.schoolA.id, account: person.account, mail: null },
        clock,
      );
      expect(data.sections.eventRsvps).toEqual([
        expect.objectContaining({
          eventId: id,
          eventTitle: "Open webinar",
          response: "going",
        }),
      ]);
      await runtime.db.transaction((tx) =>
        eraseLearnerAccount(
          tx,
          { schoolId: world.schoolA.id, schoolAccountId: person.accountId },
          clock,
        ),
      );
      const left = await runtime.db
        .select()
        .from(schema.eventRsvps)
        .where(eq(schema.eventRsvps.schoolAccountId, person.accountId));
      expect(left).toEqual([]);
    } finally {
      await runtime.close();
    }
  });
});
