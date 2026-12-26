import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import { isLearnerActorId, listAuditEvents } from "./audit-log.js";
import { changesProfile } from "./contacts.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";

const openRuntimes: Runtime[] = [];
afterEach(async () => {
  await Promise.all(openRuntimes.splice(0).map((runtime) => runtime.close()));
});

describe("isLearnerActorId", () => {
  it("is true only for a school account's public id", () => {
    expect(isLearnerActorId("cnt_01a2684f9b197d5fa3c9909a41146c8d")).toBe(true);
    expect(isLearnerActorId("IbnLdCdzGZ0mlLXP4IIJ4kdFifh1xb8T")).toBe(false);
    expect(isLearnerActorId("system")).toBe(false);
  });
});

describe("listAuditEvents", () => {
  it("names learners from their school account, never another school's", async () => {
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";
    const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    openRuntimes.push(runtime);
    const world = await seedWorld(runtime, clock);
    const accounts = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "member@example.com"));
    const learnerA = accounts.find((account) => account.schoolId === world.schoolA.id)!;
    const ownerB = (
      await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.schoolId, world.schoolB.id))
    )[0]!;
    const event = (actorId: string, resourceId: string) => ({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      actorId,
      action: "learner.profile_updated",
      resourceType: "learner",
      resourceId,
      requestId: "req_test",
      createdAt: new Date(),
    });
    await runtime.db
      .insert(schema.auditEvents)
      .values([
        event(learnerA.publicId, "learner-a"),
        event(ownerB.publicId, "school-b-account"),
        event(world.owner.id, "team-member"),
      ]);

    const log = await listAuditEvents(runtime.db, {
      schoolId: world.schoolA.id,
      limit: 100,
      includeBilling: false,
    });
    if (!log.ok) throw new Error("audit log refused");
    const actorFor = (resourceId: string) =>
      log.value.items.find((item) => item.resourceId === resourceId)?.actor;
    expect(actorFor("learner-a")).toEqual({
      kind: "user",
      name: "Member",
      email: "member@example.com",
    });
    expect(actorFor("school-b-account")).toEqual({
      kind: "user",
      name: null,
      email: null,
    });
    expect(actorFor("team-member")?.email).toBe(world.owner.email);
  });
});

describe("changes the audit log records (#1366)", () => {
  it("records spaces, learner profiles, contacts and community posts", async () => {
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";
    const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    openRuntimes.push(runtime);
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const call = async (method: string, path: string, body: unknown, status: number) => {
      const response = await dispatch(runtime, { method, path, headers, body });
      expect({ path, status: response.status }).toEqual({ path, status });
      return response.body as { id: string };
    };
    const actionsFor = async (resourceId: string) =>
      (
        await runtime.db
          .select()
          .from(schema.auditEvents)
          .where(eq(schema.auditEvents.resourceId, resourceId))
      )
        .filter((row) => row.actorId === world.owner.id)
        .map((row) => row.action)
        .sort();

    const space = await call("POST", "/v1/spaces", { name: "Private" }, 201);
    await call("PATCH", `/v1/spaces/${space.id}`, { name: "general" }, 409);
    await call(
      "PATCH",
      `/v1/spaces/${space.id}`,
      { unlocks: [{ entityType: "community" }] },
      200,
    );
    const post = await call(
      "POST",
      `/v1/spaces/${space.id}/posts`,
      { title: "Hello", content: "Hello" },
      201,
    );
    await call("DELETE", `/v1/community-posts/${post.id}`, undefined, 200);
    expect(await actionsFor(post.id)).toContain("community_post.deleted");
    const draft = await call(
      "POST",
      "/v1/community-post-drafts",
      { spaceId: space.id, title: "Draft", content: "Hello" },
      201,
    );
    await call("PATCH", `/v1/community-post-drafts/${draft.id}`, { title: "New" }, 200);
    expect(await actionsFor(draft.id)).toEqual(["community_post_draft.updated"]);
    const other = await call("POST", "/v1/spaces", { name: "Other" }, 201);
    await call("DELETE", `/v1/spaces/${space.id}`, { destinationSpaceId: other.id }, 200);
    expect(await actionsFor(space.id)).toEqual([
      "space.created",
      "space.deleted",
      "space.updated",
    ]);

    const contact = await call(
      "POST",
      "/v1/contacts",
      { email: "ana@example.com", name: "Ana", subscribedToUpdates: false },
      201,
    );
    const path = `/v1/contacts/${contact.id}`;
    await call("PATCH", path, { name: "Ana" }, 200);
    expect(await actionsFor(contact.id)).toEqual(["contact.created"]);
    await call("PATCH", path, { bio: "Teaches yoga" }, 200);
    await call("DELETE", path, undefined, 200);
    expect(await actionsFor(contact.id)).toEqual([
      "contact.created",
      "contact.deleted",
      "learner.profile_updated",
    ]);
  });
});

describe("changesProfile", () => {
  const account = { displayName: "Ana", bio: "", avatar: null };
  const avatar = { mediaId: "med_1" } as never;

  it("is true only when the name, bio or picture changes", () => {
    expect(changesProfile(account, { updatedAt: new Date(), status: "active" })).toBe(false);
    expect(changesProfile(account, { displayName: "Ana", bio: "", avatar: null })).toBe(
      false,
    );
    expect(changesProfile(account, { displayName: "Ann" })).toBe(true);
    expect(changesProfile(account, { bio: "Teaches yoga" })).toBe(true);
    expect(changesProfile(account, { avatar })).toBe(true);
    expect(changesProfile({ ...account, avatar }, { avatar: null })).toBe(true);
  });
});
