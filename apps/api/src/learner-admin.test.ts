import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./test-learner-auth.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { requestLearnerEmailCode } from "./learner-sign-in.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

describe.serial("admin learner management", () => {
  it("ports product customer invitations as an admin enrollment grant", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-04T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: adminHeaders,
      body: { kind: "course", title: "Invite course", slug: "invite-course" },
    });
    expect(created.status).toBe(201);
    const productId = (created.body as { id: string }).id;
    await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/plans`,
      headers: adminHeaders,
      body: { name: "Free access", kind: "free", amountMinor: 0 },
    });
    await ensureLiveLesson(runtime, productId);
    const published = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { status: "published" },
    });
    expect(published.status).toBe(200);

    const invited = await dispatch(runtime, {
      method: "POST",
      path: "/v1/memberships",
      headers: adminHeaders,
      body: {
        productId,
        email: "invited-learner@example.com",
        name: "Invited Learner",
      },
    });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({
      entityType: "product",
      entityId: productId,
      schoolId: world.schoolA.publicId,
      status: "active",
      isIncludedInPlan: false,
    });
    const learner = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "invited-learner@example.com"));
    expect(learner).toHaveLength(1);
    expect(learner[0]).toMatchObject({
      displayName: "Invited Learner",
      schoolId: world.schoolA.id,
      status: "active",
    });
    await runtime.close();
  });

  it("lists a school roster and suspending a learner invalidates sessions", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-04T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "roster-learner@example.com",
        password: "learner-password-1",
        name: "Roster Learner",
      },
    });
    expect(signedUp.status).toBe(201);
    const learnerCookie = signedUp.headers?.["Set-Cookie"];
    expect(learnerCookie).toBeString();

    const roster = await dispatch(runtime, {
      method: "GET",
      path: "/v1/contacts?rowsPerPage=10",
      headers: adminHeaders,
    });
    expect(roster.status).toBe(200);
    const item = (roster.body as { items: Array<{ id: string; email: string; name: string; status: string }> }).items.find(
      (it) => it.email === "roster-learner@example.com",
    );
    expect(item).toBeDefined();
    expect(item).toMatchObject({
      email: "roster-learner@example.com",
      name: "Roster Learner",
      status: "active",
    });
    const learnerId = item!.id;

    const invalidPage = await dispatch(runtime, {
      method: "GET",
      path: "/v1/contacts?page=0",
      headers: adminHeaders,
    });
    expect(invalidPage.status).toBe(400);
    expect(invalidPage.body).toMatchObject({
      code: "validation_failed",
    });

    const suspended = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/contacts/${learnerId}`,
      headers: { ...adminHeaders, "x-request-id": "req_learner_suspend" },
      body: { status: "deactivated" },
    });
    expect(suspended.status).toBe(200);
    expect(suspended.body).toMatchObject({ id: learnerId, status: "deactivated" });

    const invalidated = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/me",
      headers: {
        cookie: learnerCookie as string,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(invalidated.status).toBe(401);

    const restored = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/contacts/${learnerId}`,
      headers: adminHeaders,
      body: { status: "active" },
    });
    expect(restored.status).toBe(200);
    const signedIn = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-in",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "roster-learner@example.com",
        password: "learner-password-1",
      },
    });
    expect(signedIn.status).toBe(200);

    const events = await runtime.db
      .select({
        action: schema.auditEvents.action,
        requestId: schema.auditEvents.requestId,
      })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.resourceId, learnerId));
    expect(events).toEqual(
      expect.arrayContaining([
        { action: "learner.deactivated", requestId: "req_learner_suspend" },
        { action: "learner.restored", requestId: expect.any(String) },
      ]),
    );
    await runtime.close();
  });

  it("lets a reactivated learner sign in again", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-04T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const email = "reactivation-learner@example.com";
    const signInWithCode = async () => {
      let code = "";
      const sent = await requestLearnerEmailCode(
        runtime.db,
        { schoolPublicId: world.schoolA.publicId, email },
        clock,
        async (message) => {
          code = message.otp;
        },
      );
      expect(sent.ok).toBe(true);
      return dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/auth/email-code/verify",
        headers: { "x-school-id": world.schoolA.publicId },
        body: { email, code },
      });
    };

    const firstSignIn = await signInWithCode();
    expect(firstSignIn.status).toBe(200);
    const learnerCookie = firstSignIn.headers?.["Set-Cookie"]?.split(";", 1)[0];
    expect(learnerCookie).toBeTruthy();

    const roster = await dispatch(runtime, {
      method: "GET",
      path: "/v1/contacts?rowsPerPage=50",
      headers: adminHeaders,
    });
    const learnerId = (
      roster.body as { items: Array<{ id: string; email: string }> }
    ).items.find((item) => item.email === email)?.id;
    expect(learnerId).toBeTruthy();

    const deactivated = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/contacts/${learnerId}`,
      headers: adminHeaders,
      body: { status: "deactivated" },
    });
    expect(deactivated.status).toBe(200);

    const blocked = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/me",
      headers: { cookie: learnerCookie!, "x-school-id": world.schoolA.publicId },
    });
    expect(blocked.status).toBe(401);

    const reactivated = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/contacts/${learnerId}`,
      headers: adminHeaders,
      body: { status: "active" },
    });
    expect(reactivated.status).toBe(200);

    // The clock is frozen, so clear the first code instead of waiting out the
    // resend cooldown.
    await runtime.db.delete(schema.schoolLoginCodes);
    await runtime.db.delete(schema.rateLimitEvents);
    const secondSignIn = await signInWithCode();
    expect(secondSignIn.status).toBe(200);
    const restoredCookie = secondSignIn.headers?.["Set-Cookie"]?.split(";", 1)[0];
    const restoredMe = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/me",
      headers: { cookie: restoredCookie!, "x-school-id": world.schoolA.publicId },
    });
    expect(restoredMe.status).toBe(200);
    expect(restoredMe.body).toMatchObject({ email });

    await runtime.close();
  });

  it("links staff and learner identities through unified school accounts", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-04T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const now = clock.now();
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.userId, world.owner.id),
        ),
      );
    const ownerAccountId = account!.id;
    const [communityRow] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));

    // The owner's account already exists in schoolAccounts and was linked to the provisioned community membership
    const accounts = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        eq(schema.schoolAccounts.id, ownerAccountId),
      );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.email).toBe(world.owner.email);

    const ownerMemberships = await runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, world.schoolA.id),
          eq(schema.learnerMemberships.schoolAccountId, ownerAccountId),
          eq(schema.learnerMemberships.entityType, "community"),
        ),
      );
    expect(ownerMemberships).toHaveLength(1);
    expect(ownerMemberships[0]!.entityId).toBe(communityRow!.publicId);

    // Another staff member can also be granted a learner membership via their unified school account
    const [memberAccount] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.userId, world.member.id),
        ),
      );
    const memberAccountId = memberAccount!.id;

    await runtime.db.insert(schema.learnerMemberships).values({
      id: uuidv7(clock),
      publicId: createPublicId("lrm", clock),
      schoolId: world.schoolA.id,
      paymentPlanId: null,
      schoolAccountId: memberAccountId,
      entityType: "community",
      entityId: communityRow!.publicId,
      isIncludedInPlan: false,
      parentMembershipId: null,
      status: "active",
      role: "post",
      joiningReason: "",
      rejectionReason: null,
      createdAt: now,
      updatedAt: now,
    });

    const memberMemberships = await runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, world.schoolA.id),
          eq(schema.learnerMemberships.schoolAccountId, memberAccountId),
          eq(schema.learnerMemberships.entityType, "community"),
        ),
      );
    expect(memberMemberships).toHaveLength(1);
    expect(memberMemberships[0]!.schoolAccountId).toBe(memberAccountId);

    await runtime.close();
  });
});
