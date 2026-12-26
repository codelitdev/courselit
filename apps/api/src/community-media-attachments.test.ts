import { describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch, signInLearner } from "./test-learner-auth.js";

const text = { type: "paragraph", content: [{ type: "text", text: "Hello" }] };
const withImage = (attrs: Record<string, unknown>) =>
  JSON.stringify({ type: "doc", content: [text, { type: "image", attrs }] });

type Written = { id: string; media: Array<{ id: string }> };

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const schoolId = world.schoolA.id;
  const staff = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.schoolId, schoolId));
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, schoolId));
  const member = async (name: string) => {
    const email = `${name}@example.com`;
    const signedIn = await signInLearner(
      runtime.db,
      { email, schoolPublicId: world.schoolA.publicId },
      clock,
      "req_test",
    );
    if (!signedIn.ok) throw new Error("sign-in failed");
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email));
    await runtime.db.insert(schema.learnerMemberships).values({
      id: uuidv7(clock),
      publicId: `lrm_${name}`,
      schoolId,
      schoolAccountId: account!.id,
      entityType: "community",
      entityId: community!.publicId,
      status: "active",
      role: "post",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    return {
      accountId: account!.id,
      headers: {
        cookie: `courselit.learner.session=${signedIn.token}`,
        "x-school-id": world.schoolA.publicId,
      },
    };
  };
  const file = async (name: string, accountId: string | null) => {
    const row = {
      id: uuidv7(clock),
      publicId: `med_${name}`,
      schoolId,
      mediaLitId: `asset_${name}`,
      canonicalUrl: `https://media.test/${name}.png?Signature=${name}`,
      fileName: `${name}.png`,
      mimeType: "image/png",
      byteSize: 10,
      kind: "image" as const,
      category: accountId ? ("user_uploads" as const) : ("library" as const),
      accessPolicy: "private" as const,
      createdBySchoolAccountId: accountId,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    };
    await runtime.db.insert(schema.media).values(row);
    return row;
  };
  const send = (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) => dispatch(runtime, { method, path, headers, body });
  const listed = await send("GET", "/v1/spaces", staff);
  const spaceId = (listed.body as { items: Array<{ id: string }> }).items[0]!.id;
  const author = await member("author");
  const other = await member("other");
  return {
    runtime,
    staff,
    author,
    send,
    spaceId,
    own: await file("own", author.accountId),
    lesson: await file("lesson", null),
    others: await file("others", other.accountId),
  };
}

const mediaOf = (response: { body?: unknown }) =>
  (response.body as Written).media.map((item) => item.id);

describe.serial("files on learners' posts and comments", () => {
  it("takes the learner's own uploads and refuses any other file", async () => {
    const t = await setup();
    try {
      const posts = `/v1/learner/spaces/${t.spaceId}/posts`;
      const post = (mediaIds: string[]) =>
        t.send("POST", posts, t.author.headers, {
          title: "Hi",
          content: "Hello",
          mediaIds,
        });
      const written = await post([t.own.publicId]);
      expect(written.status).toBe(201);
      const postId = (written.body as Written).id;
      const postPath = `/v1/learner/community-posts/${postId}`;
      const saved = await t.send("GET", postPath, t.author.headers);
      expect(mediaOf(saved)).toEqual([t.own.publicId]);

      const comment = (mediaIds: string[]) =>
        t.send("POST", `${postPath}/comments`, t.author.headers, {
          content: "Hello",
          mediaIds,
        });
      const commented = await comment([t.own.publicId]);
      expect([commented.status, mediaOf(commented)]).toEqual([201, [t.own.publicId]]);
      const commentPath = `/v1/learner/community-comments/${(commented.body as Written).id}`;

      for (const { publicId } of [t.lesson, t.others]) {
        const refused = [
          await post([publicId]),
          await post([t.own.publicId, publicId]),
          await comment([publicId]),
          await t.send("PATCH", postPath, t.author.headers, { mediaIds: [publicId] }),
          await t.send("PATCH", commentPath, t.author.headers, {
            content: "Hello",
            mediaIds: [publicId],
          }),
        ];
        expect(refused.map((response) => response.status)).toEqual([
          404, 404, 404, 404, 404,
        ]);
        expect(JSON.stringify(refused)).not.toContain("Signature=");
      }
      // Nothing half-made is left, and what was attached stays.
      expect(await t.runtime.db.select().from(schema.communityPosts)).toHaveLength(1);
      expect(await t.runtime.db.select().from(schema.communityComments)).toHaveLength(
        1,
      );
      expect(mediaOf(await t.send("GET", postPath, t.author.headers))).toEqual([
        t.own.publicId,
      ]);
    } finally {
      await t.runtime.close();
    }
  });

  it("doesn't attach another file named inside the text", async () => {
    const t = await setup();
    try {
      const content = withImage({
        src: "data:image/png;base64,AAAA",
        mediaId: t.lesson.publicId,
      });
      const created = await t.send(
        "POST",
        `/v1/learner/spaces/${t.spaceId}/posts`,
        t.author.headers,
        { title: "Hi", content },
      );
      expect(created.status).toBe(201);
      const postPath = `/v1/learner/community-posts/${(created.body as Written).id}`;
      const edited = await t.send("PATCH", postPath, t.author.headers, { content });
      const commented = await t.send("POST", `${postPath}/comments`, t.author.headers, {
        content,
      });
      const recommented = await t.send(
        "PATCH",
        `/v1/learner/community-comments/${(commented.body as Written).id}`,
        t.author.headers,
        { content },
      );
      for (const response of [
        await t.send("GET", postPath, t.author.headers),
        edited,
        commented,
        recommented,
      ]) {
        expect(mediaOf(response)).toEqual([]);
        expect(JSON.stringify(response.body)).not.toContain("Signature=");
      }
      // Their own image in the text is attached.
      const own = await t.send("PATCH", postPath, t.author.headers, {
        content: withImage({ src: t.own.canonicalUrl }),
      });
      expect(mediaOf(own)).toEqual([t.own.publicId]);
    } finally {
      await t.runtime.close();
    }
  });

  it("keeps files already on a post through an edit, and lets the team attach any", async () => {
    const t = await setup();
    try {
      const created = await t.send(
        "POST",
        `/v1/learner/spaces/${t.spaceId}/posts`,
        t.author.headers,
        { title: "Hi", content: "Hello" },
      );
      const postId = (created.body as Written).id;
      const [row] = await t.runtime.db.select().from(schema.communityPosts);
      await t.runtime.db.insert(schema.mediaReferences).values({
        id: crypto.randomUUID(),
        schoolId: t.lesson.schoolId,
        mediaId: t.lesson.id,
        resourceType: "community_content",
        resourceInternalId: row!.id,
        resourcePublicId: postId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const edited = await t.send(
        "PATCH",
        `/v1/learner/community-posts/${postId}`,
        t.author.headers,
        { mediaIds: [t.lesson.publicId, t.own.publicId] },
      );
      expect(edited.status).toBe(200);
      expect(mediaOf(edited).sort()).toEqual(
        [t.lesson.publicId, t.own.publicId].sort(),
      );

      const staffPost = await t.send("POST", `/v1/spaces/${t.spaceId}/posts`, t.staff, {
        title: "From the team",
        content: "Hello",
        mediaIds: [t.lesson.publicId],
      });
      expect(staffPost.status).toBe(201);
    } finally {
      await t.runtime.close();
    }
  });
});
