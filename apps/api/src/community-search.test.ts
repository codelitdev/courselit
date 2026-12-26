import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import { decodeSearchCursor, encodeSearchCursor } from "./community-search.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

type Headers = Record<string, string>;
type Match = {
  kind: "post" | "comment";
  commentId: string | null;
  commentAuthor: { name: string; email: string | null; profileId?: string } | null;
  snippet: string;
};
type Hit = {
  id: string;
  title: string;
  spaceId: string | null;
  author: { name: string; email: string | null; profileId?: string } | null;
  space?: { id: string };
  match: Match;
};
type Page = { items: Hit[]; nextCursor: string | null };

let runtime: Runtime;
let world: SeededWorld;
let admin: Headers;
let community: typeof schema.communities.$inferSelect;
/** Public space ids. */
const spaces: Record<"open" | "locked" | "course", string> = {
  open: "",
  locked: "",
  course: "",
};
const spaceRowIds: Record<string, string> = {};
const learners: Record<
  string,
  { headers: Headers; publicId: string; accountId: string }
> = {};
let minute = 0;

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

function request(method: string, path: string, headers: Headers, body?: unknown) {
  return dispatch(runtime, { method, path, headers, body });
}

function doc(text: string) {
  return JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text,
            marks: [
              { type: "link", attrs: { href: "https://example.com/hidden-link" } },
            ],
          },
        ],
      },
    ],
  });
}

function nextTime() {
  minute += 1;
  return new Date(Date.UTC(2026, 2, 10, 1, minute));
}

async function signUp(name: string, email: string) {
  const response = await request(
    "POST",
    "/v1/learner/auth/sign-up",
    {
      "x-school-id": world.schoolA.publicId,
    },
    {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name,
    },
  );
  expect(response.status).toBe(201);
  const publicId = (response.body as { id: string }).id;
  const [account] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, publicId));
  return {
    headers: { cookie: cookieOf(response), "x-school-id": world.schoolA.publicId },
    publicId,
    accountId: account!.id,
  };
}

async function addPost(
  space: string,
  author: string | null,
  title: string,
  body: string,
  options: { deleted?: boolean; schoolId?: string; communityId?: string } = {},
) {
  const id = uuidv7();
  const at = nextTime();
  await runtime.db.insert(schema.communityPosts).values({
    id,
    publicId: `pst_search_${minute}`,
    schoolId: options.schoolId ?? world.schoolA.id,
    communityId: options.communityId ?? community.id,
    schoolAccountId: author,
    title,
    content: body,
    spaceId: space,
    deletedAt: options.deleted ? at : null,
    createdAt: at,
    updatedAt: at,
  });
  return { id, publicId: `pst_search_${minute}` };
}

async function addComment(
  post: { id: string },
  author: string | null,
  body: string,
  options: { deleted?: boolean } = {},
) {
  const at = nextTime();
  const publicId = `cmt_search_${minute}`;
  await runtime.db.insert(schema.communityComments).values({
    id: uuidv7(),
    publicId,
    schoolId: world.schoolA.id,
    communityId: community.id,
    postId: post.id,
    schoolAccountId: author,
    content: body,
    deletedAt: options.deleted ? at : null,
    createdAt: at,
    updatedAt: at,
  });
  return publicId;
}

async function search(headers: Headers, params: Record<string, string>) {
  const response = await request(
    "GET",
    `/v1/learner/feed/search?${new URLSearchParams(params).toString()}`,
    headers,
  );
  return response;
}

async function titles(headers: Headers, params: Record<string, string>) {
  const response = await search(headers, params);
  expect(response.status).toBe(200);
  return (response.body as Page).items.map((item) => item.title).sort();
}

let lockedPost: { id: string; publicId: string };
let shaderPost: { id: string; publicId: string };
let commentHitPost: { id: string; publicId: string };
let commentHitId: string;

beforeAll(async () => {
  const clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  runtime = await createPgliteRuntime({ clock });
  world = await seedWorld(runtime, clock);
  admin = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };
  [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const plan = async (name: string) => {
    const response = await request(
      "POST",
      `/v1/communities/${community.publicId}/plans`,
      admin,
      { name, kind: "free", type: "free" },
    );
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  };
  const basicPlanId = await plan("Basic");
  const insidersPlanId = await plan("Insiders");
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community.id));
  const open = await request("POST", "/v1/spaces", admin, {
    name: "Hangout",
    unlocks: [{ entityType: "community" }],
  });
  expect(open.status).toBe(201);
  spaces.open = (open.body as { id: string }).id;
  const locked = await request("POST", "/v1/spaces", admin, {
    name: "Insiders lounge",
    unlocks: [{ entityType: "community", planIds: [insidersPlanId] }],
  });
  expect(locked.status).toBe(201);
  spaces.locked = (locked.body as { id: string }).id;
  const course = await request("POST", "/v1/products", admin, {
    kind: "course",
    title: "Shader course",
  });
  expect(course.status).toBe(201);
  const courseId = (course.body as { id: string }).id;
  expect(
    (await request("PATCH", `/v1/products/${courseId}`, admin, { discussions: true }))
      .status,
  ).toBe(200);
  // Learners reach a course's discussion only while the course is live.
  await runtime.db
    .update(schema.products)
    .set({ status: "published" })
    .where(eq(schema.products.publicId, courseId));
  const courseRead = await request("GET", `/v1/products/${courseId}`, admin);
  spaces.course = (courseRead.body as { discussionSpaceId: string }).discussionSpaceId;
  for (const key of ["open", "locked", "course"] as const) {
    const [row] = await runtime.db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.publicId, spaces[key]));
    spaceRowIds[key] = row!.id;
  }

  learners.bob = await signUp("Bob Builder", "bob@search.test");
  learners.carol = await signUp("Carol Cook", "carol@search.test");
  for (const [key, planId] of [
    ["bob", basicPlanId],
    ["carol", basicPlanId],
  ] as const) {
    const joined = await request(
      "POST",
      `/v1/learner/communities/${community.publicId}/checkout`,
      { ...learners[key]!.headers, "idempotency-key": `join-${key}` },
      { planId, joiningReason: "Hello" },
    );
    expect(joined.status).toBe(201);
  }
  learners.outsider = await signUp("Oscar Outsider", "oscar@search.test");

  const { bob, carol } = learners as Required<typeof learners>;
  shaderPost = await addPost(
    spaceRowIds.open!,
    bob!.accountId,
    "Shader tips",
    doc("Write your fragment shaders in small steps."),
  );
  commentHitPost = await addPost(
    spaceRowIds.open!,
    carol!.accountId,
    "Weekly check-in",
    doc("What did everyone ship?"),
  );
  commentHitId = await addComment(
    commentHitPost,
    bob!.accountId,
    doc("I finally fixed my lighting with a custom shader."),
  );
  await addComment(commentHitPost, carol!.accountId, doc("Removed"), { deleted: true });
  await addPost(
    spaceRowIds.open!,
    carol!.accountId,
    "Café meetup",
    "Plain-text body: ¿cómo está? Größe zählt.",
  );
  await addPost(
    spaceRowIds.open!,
    carol!.accountId,
    "Deleted shader rant",
    doc("shader shader shader"),
    { deleted: true },
  );
  const deletedComments = await addPost(
    spaceRowIds.open!,
    carol!.accountId,
    "Unrelated title",
    doc("Nothing to see"),
  );
  await addComment(deletedComments, carol!.accountId, doc("palette swap trick"), {
    deleted: true,
  });
  lockedPost = await addPost(
    spaceRowIds.locked!,
    carol!.accountId,
    "Insider shader secrets",
    doc("Only for insiders."),
  );
  await addPost(
    spaceRowIds.course!,
    carol!.accountId,
    "Course shader homework",
    doc("Course buyers only."),
  );
  // Another school's post with the same words.
  const [otherCommunity] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolB.id));
  expect(otherCommunity).toBeTruthy();
  if (otherCommunity) {
    const otherSpace = uuidv7();
    await runtime.db.insert(schema.spaces).values({
      id: otherSpace,
      publicId: "spc_other_school_search",
      schoolId: world.schoolB.id,
      name: "Other",
      slug: "other-search",
      description: "",
      logo: "",
      featuredImage: null,
      follow: false,
      whoCanPost: "members",
      position: 99,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await addPost(otherSpace, null, "Other school shader", doc("shader"), {
      schoolId: world.schoolB.id,
      communityId: otherCommunity.id,
    });
  }
});

afterAll(async () => {
  await runtime?.close();
});

describe("learner community search", () => {
  it("finds posts by title and body, and posts whose comments match", async () => {
    expect(await titles(learners.carol!.headers, { q: "shader" })).toEqual([
      "Shader tips",
      "Weekly check-in",
    ]);
    const response = await search(learners.carol!.headers, { q: "lighting" });
    const [hit] = (response.body as Page).items;
    expect(hit).toMatchObject({
      id: commentHitPost.publicId,
      title: "Weekly check-in",
      space: { id: spaces.open },
      match: {
        kind: "comment",
        commentId: commentHitId,
        commentAuthor: { name: "Bob Builder", email: null },
        snippet: "I finally fixed my lighting with a custom shader.",
      },
    });
    expect(hit!.author).toMatchObject({ name: "Carol Cook", email: null });
  });

  it("returns a post match with its body snippet, preferring the post over its comments", async () => {
    const response = await search(learners.bob!.headers, { q: "fragment" });
    expect((response.body as Page).items).toEqual([
      expect.objectContaining({
        id: shaderPost.publicId,
        match: expect.objectContaining({
          kind: "post",
          commentId: null,
          commentAuthor: null,
          snippet: "Write your fragment shaders in small steps.",
        }),
      }),
    ]);
  });

  it("matches word prefixes but not the editor document's structure", async () => {
    expect(await titles(learners.bob!.headers, { q: "shad" })).toEqual([
      "Shader tips",
      "Weekly check-in",
    ]);
    expect(await titles(learners.bob!.headers, { q: "paragraph" })).toEqual([]);
    expect(await titles(learners.bob!.headers, { q: "hidden-link" })).toEqual([]);
  });

  it("supports phrases, exclusions and alternatives", async () => {
    expect(await titles(learners.bob!.headers, { q: '"small steps"' })).toEqual([
      "Shader tips",
    ]);
    expect(await titles(learners.bob!.headers, { q: '"steps small"' })).toEqual([]);
    expect(await titles(learners.bob!.headers, { q: "shader -lighting" })).toEqual([
      "Shader tips",
    ]);
    expect(await titles(learners.bob!.headers, { q: "fragment or ship" })).toEqual([
      "Shader tips",
      "Weekly check-in",
    ]);
  });

  it("finds accented and non-English words, ignoring case", async () => {
    expect(await titles(learners.bob!.headers, { q: "CAFÉ" })).toEqual(["Café meetup"]);
    expect(await titles(learners.bob!.headers, { q: "cómo" })).toEqual(["Café meetup"]);
    expect(await titles(learners.bob!.headers, { q: "größe zählt" })).toEqual([
      "Café meetup",
    ]);
  });

  it("leaves out deleted posts and deleted comments", async () => {
    expect(await titles(learners.bob!.headers, { q: "rant" })).toEqual([]);
    expect(await titles(learners.bob!.headers, { q: "palette" })).toEqual([]);
    expect(await titles(learners.bob!.headers, { q: "removed" })).toEqual([]);
  });

  it("never returns posts from spaces the learner can't open or other schools", async () => {
    expect(
      await titles(learners.bob!.headers, { q: "insider or course or other" }),
    ).toEqual([]);
    expect(await titles(learners.outsider!.headers, { q: "shader" })).toEqual([]);
    expect(
      (await search(learners.bob!.headers, { q: "shader", spaceId: spaces.locked }))
        .status,
    ).toBe(404);
    expect(
      (await search(learners.bob!.headers, { q: "shader", spaceId: spaces.course }))
        .status,
    ).toBe(404);
    expect(
      (
        await search(learners.bob!.headers, {
          q: "shader",
          spaceId: "spc_other_school_search",
        })
      ).status,
    ).toBe(404);
  });

  it("filters by space and by author", async () => {
    expect(
      await titles(learners.bob!.headers, { q: "shader", spaceId: spaces.open }),
    ).toEqual(["Shader tips", "Weekly check-in"]);
    // Bob wrote the post and the matching comment.
    expect(
      await titles(learners.bob!.headers, {
        q: "shader",
        authorId: learners.bob!.publicId,
      }),
    ).toEqual(["Shader tips", "Weekly check-in"]);
    expect(
      await titles(learners.bob!.headers, {
        q: "shader",
        authorId: learners.carol!.publicId,
      }),
    ).toEqual([]);
    expect(
      await titles(learners.bob!.headers, {
        q: "ship",
        authorId: learners.carol!.publicId,
      }),
    ).toEqual(["Weekly check-in"]);
    expect(
      await titles(learners.bob!.headers, { q: "shader", authorId: "acct_missing" }),
    ).toEqual([]);
  });

  it("pages through results, newest first or best first", async () => {
    const first = await search(learners.bob!.headers, {
      q: "shader",
      sort: "newest",
      limit: "1",
    });
    expect(first.status).toBe(200);
    const page1 = first.body as Page;
    expect(page1.items.map((item) => item.title)).toEqual(["Weekly check-in"]);
    expect(page1.nextCursor).toBeTruthy();
    const second = await search(learners.bob!.headers, {
      q: "shader",
      sort: "newest",
      limit: "1",
      cursor: page1.nextCursor!,
    });
    const page2 = second.body as Page;
    expect(page2.items.map((item) => item.title)).toEqual(["Shader tips"]);
    expect(page2.nextCursor).toBeNull();

    // "shader" is in Shader tips' title and body, so it ranks above the comment hit.
    const best = await search(learners.bob!.headers, {
      q: "shader",
      sort: "relevance",
    });
    expect((best.body as Page).items.map((item) => item.title)).toEqual([
      "Shader tips",
      "Weekly check-in",
    ]);
  });

  it("rejects empty queries and bad cursors, and finds nothing for punctuation", async () => {
    expect((await search(learners.bob!.headers, { q: "" })).status).toBe(400);
    expect((await search(learners.bob!.headers, { q: "   " })).status).toBe(400);
    expect((await search(learners.bob!.headers, { q: "x".repeat(201) })).status).toBe(
      400,
    );
    expect(
      (await search(learners.bob!.headers, { q: "shader", cursor: "not-a-cursor" }))
        .status,
    ).toBe(400);
    expect(
      (await search(learners.bob!.headers, { q: "shader", sort: "oldest" })).status,
    ).toBe(400);
    for (const q of ["'\":&|!()", "&", "!!", "<->", "\\", "--", '"']) {
      const response = await search(learners.bob!.headers, { q });
      expect(response.status).toBe(200);
      expect((response.body as Page).items).toEqual([]);
    }
    expect(await titles(learners.bob!.headers, { q: "shader's & (tips)" })).toEqual([]);
    expect(await titles(learners.bob!.headers, { q: "shader:* | tips" })).toEqual([
      "Shader tips",
    ]);
  });

  it("needs a signed-in learner", async () => {
    const response = await request("GET", "/v1/learner/feed/search?q=shader", {
      "x-school-id": world.schoolA.publicId,
    });
    expect(response.status).toBe(401);
  });
});

describe("admin community post search", () => {
  function list(params: Record<string, string>) {
    return request(
      "GET",
      `/v1/communities/${community.publicId}/posts?${new URLSearchParams(params).toString()}`,
      admin,
    );
  }

  it("searches every space, with author emails for the team", async () => {
    const response = await list({ search: "shader", sort: "newest" });
    expect(response.status).toBe(200);
    const items = (response.body as Page).items;
    expect(items.map((item) => item.title)).toEqual([
      "Course shader homework",
      "Insider shader secrets",
      "Weekly check-in",
      "Shader tips",
    ]);
    expect(items[2]!.match).toMatchObject({
      kind: "comment",
      commentId: commentHitId,
      commentAuthor: { name: "Bob Builder", email: "bob@search.test" },
    });
    expect(items[0]!.author).toMatchObject({ email: "carol@search.test" });
  });

  it("filters by space and author, and pages", async () => {
    const locked = await list({ search: "shader", spaceId: spaces.locked });
    expect((locked.body as Page).items.map((item) => item.id)).toEqual([
      lockedPost.publicId,
    ]);
    const byBob = await list({ search: "shader", authorId: learners.bob!.publicId });
    expect((byBob.body as Page).items.map((item) => item.title).sort()).toEqual([
      "Shader tips",
      "Weekly check-in",
    ]);
    const first = await list({ search: "shader", sort: "newest", limit: "3" });
    const page1 = first.body as Page;
    expect(page1.items).toHaveLength(3);
    const second = await list({
      search: "shader",
      sort: "newest",
      limit: "3",
      cursor: page1.nextCursor!,
    });
    expect((second.body as Page).items.map((item) => item.title)).toEqual([
      "Shader tips",
    ]);
    expect((second.body as Page).nextCursor).toBeNull();
  });

  it("filters the plain list by author, without a match", async () => {
    const response = await list({ authorId: learners.bob!.publicId });
    expect(response.status).toBe(200);
    const items = (response.body as Page).items;
    expect(items.map((item) => item.title)).toEqual(["Shader tips"]);
    expect(items[0]).not.toHaveProperty("match");
  });

  it("treats a blank search as the plain list and rejects a search cursor without it", async () => {
    const blank = await list({ search: "  " });
    expect(blank.status).toBe(200);
    expect((blank.body as Page).items.length).toBeGreaterThan(4);
    const cursor = encodeSearchCursor(3);
    expect((await list({ cursor })).status).toBe(400);
  });
});

describe("search cursors", () => {
  it("round-trips offsets and rejects anything else", () => {
    expect(decodeSearchCursor(encodeSearchCursor(40))).toBe(40);
    expect(decodeSearchCursor(undefined)).toBe(0);
    expect(decodeSearchCursor("nope")).toBeNull();
    expect(
      decodeSearchCursor(
        Buffer.from(JSON.stringify({ offset: -1 })).toString("base64url"),
      ),
    ).toBeNull();
  });
});
