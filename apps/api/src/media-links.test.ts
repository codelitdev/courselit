import { describe, expect, it } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { linkNeedsRenewal } from "./media-links.js";
import { MemoryMediaLitClient } from "./media.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch, signInLearner } from "./test-learner-auth.js";

const START = new Date("2026-03-01T00:00:00.000Z");
const MINUTE = 60_000;

/** Signs links for an hour, as MediaLit does. */
class SigningClient extends MemoryMediaLitClient {
  calls: string[] = [];
  down = false;
  running = 0;
  most = 0;
  constructor(private readonly clock: Clock) {
    super(() => clock.now());
  }
  link(id: string, at = this.clock.now()) {
    const expires = Math.floor(at.getTime() / 1000) + 3600;
    return `https://media.test/i/${id}/main.png?Expires=${expires}&Signature=s${expires}`;
  }
  override async getAsset(input: { schoolId: string; mediaLitId: string }) {
    this.calls.push(input.mediaLitId);
    this.running += 1;
    this.most = Math.max(this.most, this.running);
    await new Promise((resolve) => setTimeout(resolve, 1));
    this.running -= 1;
    if (this.down) throw new Error("rate_limited");
    return {
      mediaLitId: input.mediaLitId,
      group: input.schoolId,
      canonicalUrl: this.link(input.mediaLitId),
      thumbnailUrl: null,
      fileName: "main.png",
      mimeType: "image/png",
      byteSize: 10,
      width: null,
      height: null,
    };
  }
}

const doc = (src: string, words = "Hello") =>
  JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: words }] },
      { type: "image", attrs: { src } },
    ],
  });

type Post = {
  id: string;
  content: string;
  editedAt: string | null;
  media: Array<{ id: string; url: string }>;
};

async function setup() {
  let at = START;
  const clock: Clock = { now: () => new Date(at) };
  const pass = (minutes: number) => {
    at = new Date(at.getTime() + minutes * MINUTE);
  };
  const mediaLit = new SigningClient(clock);
  const runtime = await createPgliteRuntime({ clock, mediaLit });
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
  const signedIn = await signInLearner(
    runtime.db,
    { email: "author@example.com", schoolPublicId: world.schoolA.publicId },
    clock,
    "req_test",
  );
  if (!signedIn.ok) throw new Error("sign-in failed");
  const learner = {
    cookie: `courselit.learner.session=${signedIn.token}`,
    "x-school-id": world.schoolA.publicId,
  };
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.email, "author@example.com"));
  await runtime.db.insert(schema.learnerMemberships).values({
    id: uuidv7(clock),
    publicId: "lrm_author",
    schoolId,
    schoolAccountId: account!.id,
    entityType: "community",
    entityId: community!.publicId,
    status: "active",
    role: "post",
    createdAt: at,
    updatedAt: at,
  });
  const file = async (name: string, accountId: string | null) => {
    const row = {
      id: uuidv7(clock),
      publicId: `med_${name}`,
      schoolId,
      mediaLitId: name,
      canonicalUrl: mediaLit.link(name),
      fileName: "main.png",
      mimeType: "image/png",
      byteSize: 10,
      kind: "image" as const,
      accessPolicy: "private" as const,
      createdBySchoolAccountId: accountId,
      createdAt: at,
      updatedAt: at,
    };
    await runtime.db.insert(schema.media).values(row);
    return row;
  };
  const send = async (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) => {
    const response = await dispatch(runtime, { method, path, headers, body });
    return { status: response.status, body: response.body as Post };
  };
  const spaces = await send("GET", "/v1/spaces", staff);
  const spaceId = (spaces.body as unknown as { items: Array<{ id: string }> }).items[0]!
    .id;
  return {
    runtime,
    mediaLit,
    staff,
    learner,
    account: account!,
    file,
    send,
    spaceId,
    pass,
  };
}

describe.serial("private links in responses", () => {
  it("knows when a link is about to expire", () => {
    const expires = (minutes: number) =>
      `https://m.test/a?Expires=${START.getTime() / 1000 + minutes * 60}&Signature=x`;
    const amazon =
      "https://m.test/a?X-Amz-Date=20260301T000000Z&X-Amz-Expires=900&X-Amz-Signature=x";
    const later = (minutes: number) => new Date(START.getTime() + minutes * MINUTE);
    expect([
      linkNeedsRenewal("https://m.test/public.png", START),
      linkNeedsRenewal(expires(60), START),
      linkNeedsRenewal(expires(19), START),
      linkNeedsRenewal(expires(-5), START),
      linkNeedsRenewal(amazon, later(9)),
      linkNeedsRenewal(amazon, later(11)),
    ]).toEqual([false, false, true, true, false, true]);
  });

  it("renews a post's files and the images in its text, once per file", async () => {
    const t = await setup();
    try {
      const own = await t.file("own", t.account.id);
      const created = await t.send(
        "POST",
        `/v1/learner/spaces/${t.spaceId}/posts`,
        t.learner,
        {
          title: "Hi",
          content: doc(own.canonicalUrl),
        },
      );
      expect(created.status).toBe(201);
      const path = `/v1/learner/community-posts/${created.body.id}`;
      await t.send("GET", path, t.learner);
      expect(t.mediaLit.calls).toEqual([]);

      t.pass(120);
      const fresh = t.mediaLit.link("own");
      const read = await t.send("GET", path, t.learner);
      expect(read.body.media.map((item) => item.url)).toEqual([fresh]);
      expect(read.body.content).toBe(doc(fresh));
      const feed = await t.send("GET", "/v1/learner/feed", t.learner);
      expect(JSON.stringify(feed.body)).toContain(fresh);
      expect(JSON.stringify(feed.body)).not.toContain(own.canonicalUrl);
      expect(t.mediaLit.calls).toEqual(["own"]);

      // Sending the text back as it was read is not an edit, and the saved link stays.
      const same = await t.send("PATCH", path, t.learner, {
        content: read.body.content,
      });
      expect([same.status, same.body.editedAt]).toEqual([200, null]);
      const edited = await t.send("PATCH", path, t.learner, {
        content: doc(fresh, "Changed"),
      });
      expect([edited.status, edited.body.content]).toEqual([
        200,
        doc(fresh, "Changed"),
      ]);
      const comment = await t.send("POST", `${path}/comments`, t.learner, {
        content: doc(fresh),
      });
      expect([comment.status, comment.body.content]).toEqual([201, doc(fresh)]);
      const recomment = await t.send(
        "PATCH",
        `/v1/learner/community-comments/${comment.body.id}`,
        t.learner,
        { content: doc(fresh) },
      );
      expect([recomment.status, recomment.body.editedAt]).toEqual([200, null]);
      const [post] = await t.runtime.db.select().from(schema.communityPosts);
      const [saved] = await t.runtime.db.select().from(schema.communityComments);
      expect([post!.content, saved!.content]).toEqual([
        doc(own.canonicalUrl, "Changed"),
        doc(own.canonicalUrl),
      ]);
    } finally {
      await t.runtime.close();
    }
  });

  it("never brings back a link that was only pasted into a post", async () => {
    const t = await setup();
    try {
      const lesson = await t.file("lesson", null);
      t.pass(120);
      const created = await t.send(
        "POST",
        `/v1/learner/spaces/${t.spaceId}/posts`,
        t.learner,
        {
          title: "Hi",
          content: doc(lesson.canonicalUrl),
        },
      );
      const path = `/v1/learner/community-posts/${created.body.id}`;
      const read = await t.send("GET", path, t.learner);
      expect(read.body.content).toBe(doc(lesson.canonicalUrl));
      // Nor does knowing where the file is give out its saved link.
      const guess = `${lesson.canonicalUrl.split("?")[0]}?Signature=guess`;
      const refused = await t.send("PATCH", path, t.learner, { content: doc(guess) });
      expect(refused.status).toBe(400);
      expect(t.mediaLit.calls).toEqual([]);
    } finally {
      await t.runtime.close();
    }
  });

  it("renews the media library and drafts for the team", async () => {
    const t = await setup();
    try {
      const lesson = await t.file("lesson", null);
      const draft = await t.send("POST", "/v1/community-post-drafts", t.staff, {
        spaceId: t.spaceId,
        title: "Soon",
        content: doc(lesson.canonicalUrl),
      });
      expect(draft.status).toBe(201);
      t.pass(120);
      const fresh = t.mediaLit.link("lesson");
      const one = await t.send("GET", `/v1/media/${lesson.publicId}`, t.staff);
      expect(one.body).toMatchObject({ canonicalUrl: fresh });
      const list = await t.send("GET", "/v1/media", t.staff);
      expect(list.body).toMatchObject({ items: [{ canonicalUrl: fresh }] });
      const path = `/v1/community-post-drafts/${draft.body.id}`;
      expect((await t.send("GET", path, t.staff)).body.content).toBe(doc(fresh));
      await t.send("PATCH", path, t.staff, { content: doc(fresh, "Later") });
      const [row] = await t.runtime.db.select().from(schema.communityPostDrafts);
      expect(row!.content).toBe(doc(lesson.canonicalUrl, "Later"));
      expect(t.mediaLit.calls).toEqual(["lesson"]);
    } finally {
      await t.runtime.close();
    }
  });

  it("still answers when links can't be renewed, and doesn't ask again at once", async () => {
    const t = await setup();
    try {
      for (let i = 0; i < 20; i += 1) await t.file(`f${i}`, null);
      t.pass(120);
      t.mediaLit.down = true;
      for (let i = 0; i < 2; i += 1) {
        expect((await t.send("GET", "/v1/media?limit=50", t.staff)).status).toBe(200);
      }
      expect(t.mediaLit.calls).toHaveLength(20);
      expect(t.mediaLit.most).toBeLessThanOrEqual(8);
      t.mediaLit.down = false;
      t.pass(2);
      const list = await t.send("GET", "/v1/media?limit=50", t.staff);
      expect(JSON.stringify(list.body)).toContain(t.mediaLit.link("f0"));
    } finally {
      await t.runtime.close();
    }
  });
});
