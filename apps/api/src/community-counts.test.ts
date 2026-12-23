import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

describe.serial("community counts", () => {
  it("counts active members and live posts on the admin community read", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const [community] = await runtime.db
        .select()
        .from(schema.communities)
        .where(eq(schema.communities.schoolId, world.schoolA.id));
      const counts = async () => {
        const byId = await dispatch(runtime, {
          method: "GET",
          path: `/v1/communities/${community!.publicId}`,
          headers,
        });
        const singleton = await dispatch(runtime, {
          method: "GET",
          path: "/v1/community",
          headers,
        });
        expect(byId.status).toBe(200);
        expect(singleton.status).toBe(200);
        const body = byId.body as { membersCount: number; postsCount: number };
        // Both reads of the school's community agree.
        expect(singleton.body).toMatchObject({
          membersCount: body.membersCount,
          postsCount: body.postsCount,
        });
        return { membersCount: body.membersCount, postsCount: body.postsCount };
      };
      const before = await counts();

      const now = clock.now();
      const accounts: string[] = [];
      for (const [index, status] of (
        ["active", "active", "pending", "rejected", "expired"] as const
      ).entries()) {
        const userId = uuidv7(clock);
        const accountId = uuidv7(clock);
        const email = `member-${index}@example.com`;
        await runtime.db.insert(schema.user).values({
          id: userId,
          email,
          name: email,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        });
        await runtime.db.insert(schema.schoolAccounts).values({
          id: accountId,
          publicId: createPublicId("sca", clock),
          schoolId: world.schoolA.id,
          userId,
          email,
          displayName: email,
          status: "active",
          createdAt: now,
          updatedAt: now,
        });
        await runtime.db.insert(schema.learnerMemberships).values({
          id: uuidv7(clock),
          publicId: createPublicId("lrm", clock),
          schoolId: world.schoolA.id,
          schoolAccountId: accountId,
          entityType: "community",
          entityId: community!.publicId,
          status,
          role: "post",
          createdAt: now,
          updatedAt: now,
        });
        accounts.push(accountId);
      }
      for (const deletedAt of [null, null, now]) {
        await runtime.db.insert(schema.communityPosts).values({
          id: uuidv7(clock),
          publicId: createPublicId("pst", clock),
          schoolId: world.schoolA.id,
          communityId: community!.id,
          schoolAccountId: accounts[0]!,
          title: "Hello",
          content: "",
          deletedAt,
          createdAt: now,
          updatedAt: now,
        });
      }

      // Two active members join; pending, rejected and expired ones don't
      // count, and neither does a deleted post.
      expect(await counts()).toEqual({
        membersCount: before.membersCount + 2,
        postsCount: before.postsCount + 2,
      });
    } finally {
      await runtime.close();
    }
  });

  it("reads the school's live community, not a deleted one", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-05T15:30:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const [live] = await runtime.db
        .select()
        .from(schema.communities)
        .where(eq(schema.communities.schoolId, world.schoolA.id));
      // A deleted community, as a school keeps after deleting one or a moved
      // school brings from 0.74. Its slug sorts first, so a lookup that
      // doesn't skip deleted communities finds it.
      await runtime.db.insert(schema.communities).values({
        id: uuidv7(clock),
        publicId: createPublicId("com", clock),
        schoolId: world.schoolA.id,
        name: "Old community",
        slug: "0-old-community",
        deletedAt: clock.now(),
        createdBy: live!.createdBy,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });

      const response = await dispatch(runtime, {
        method: "GET",
        path: "/v1/community",
        headers: {
          cookie: world.owner.sessionCookie,
          "x-school-id": world.schoolA.publicId,
        },
      });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ id: live!.publicId });
    } finally {
      await runtime.close();
    }
  });
});
