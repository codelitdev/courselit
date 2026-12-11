import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import {
  normalizeProfileFields,
  profileFieldValues,
  safeProfileLinks,
  validateProfileFieldAnswers,
} from "./community-directory.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

type Headers = Record<string, string>;
type DirectoryMember = {
  id: string;
  name: string;
  headline: string;
  role: string;
  team: boolean;
};
type Directory = {
  items: DirectoryMember[];
  nextCursor: string | null;
  filters: {
    spaces: Array<{ id: string; name: string }>;
    plans: Array<{ id: string; name: string }>;
  };
};

let runtime: Runtime;
let world: SeededWorld;
let admin: Headers;
let community: typeof schema.communities.$inferSelect;
let basicPlanId: string;
let insidersPlanId: string;
let loungeSpaceId: string;
let hangoutSpaceId: string;
const learners: Record<string, { headers: Headers; publicId: string }> = {};

function cookieOf(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

async function signUp(name: string, email: string, schoolPublicId: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": schoolPublicId },
    body: { schoolId: schoolPublicId, email, password: "learner-password-1", name },
  });
  expect(response.status).toBe(201);
  return {
    headers: { cookie: cookieOf(response), "x-school-id": schoolPublicId },
    publicId: (response.body as { id: string }).id,
  };
}

async function join(headers: Headers, planId: string, key: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/communities/${community.publicId}/checkout`,
    headers: { ...headers, "idempotency-key": key },
    body: { planId, joiningReason: "Hello" },
  });
  expect(response.status).toBe(201);
}

async function accountIdOf(publicId: string) {
  const [row] = await runtime.db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.publicId, publicId));
  return row!.id;
}

function request(
  method: string,
  path: string,
  headers: Headers,
  body?: Record<string, unknown>,
) {
  return dispatch(runtime, { method, path, headers, body });
}

function directory(headers: Headers, params: Record<string, string> = {}) {
  const query = new URLSearchParams(params).toString();
  return request(
    "GET",
    `/v1/learner/communities/${community.publicId}/members${query ? `?${query}` : ""}`,
    headers,
  );
}

async function names(headers: Headers, params: Record<string, string> = {}) {
  const response = await directory(headers, params);
  expect(response.status).toBe(200);
  return (response.body as Directory).items.map((item) => item.name).sort();
}

function setDirectory(body: Record<string, unknown>) {
  return request("PATCH", `/v1/communities/${community.publicId}/directory`, admin, body);
}

function setOwnProfile(who: string, body: Record<string, unknown>) {
  return request(
    "PATCH",
    `/v1/learner/communities/${community.publicId}/profile`,
    learners[who]!.headers,
    body,
  );
}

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
  basicPlanId = await plan("Basic");
  insidersPlanId = await plan("Insiders");
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community.id));
  const lounge = await request("POST", "/v1/spaces", admin, {
    name: "Insiders lounge",
    unlocks: [{ entityType: "community", planIds: [insidersPlanId] }],
  });
  expect(lounge.status).toBe(201);
  loungeSpaceId = (lounge.body as { id: string }).id;
  const general = await request("POST", "/v1/spaces", admin, {
    name: "Hangout",
    unlocks: [{ entityType: "community" }],
  });
  expect(general.status).toBe(201);
  hangoutSpaceId = (general.body as { id: string }).id;

  for (const [key, name, plan] of [
    ["alice", "Alice Archer", insidersPlanId],
    ["bob", "Bob Builder", basicPlanId],
    ["carol", "Carol Cook", basicPlanId],
    ["dave", "Dave Diver", basicPlanId],
    ["erin", "Erin Expired", basicPlanId],
  ] as const) {
    learners[key] = await signUp(name, `${key}@studio.test`, world.schoolA.publicId);
    await join(learners[key]!.headers, plan, `join-${key}`);
  }
  learners.outsider = await signUp("Oscar Outsider", "oscar@studio.test", world.schoolA.publicId);
  // The owner, signed in to the school's site like a learner.
  const ownerSignIn = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-in",
    headers: { "x-school-id": world.schoolA.publicId },
    body: { schoolId: world.schoolA.publicId, email: world.owner.email },
  });
  expect(ownerSignIn.status).toBe(200);
  learners.owner = {
    headers: { cookie: cookieOf(ownerSignIn), "x-school-id": world.schoolA.publicId },
    publicId: (ownerSignIn.body as { id: string }).id,
  };
});

afterAll(async () => {
  await runtime?.close();
});

describe("community member directory", () => {
  it("is off by default and shows nothing", async () => {
    expect((await directory(learners.alice!.headers)).status).toBe(404);
    const settings = await request(
      "GET",
      `/v1/communities/${community.publicId}/directory`,
      admin,
    );
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({
      enabled: false,
      membersCanFilterByPlan: false,
      profileFields: [],
    });
    const own = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/profile`,
      learners.alice!.headers,
    );
    expect(own.body).toMatchObject({ directoryEnabled: false, showInDirectory: false });
    expect(
      (
        await request(
          "GET",
          `/v1/learner/communities/${community.publicId}/members/${learners.bob!.publicId}`,
          learners.alice!.headers,
        )
      ).status,
    ).toBe(404);
  });

  it("refuses learners the directory settings", async () => {
    expect(
      (
        await request(
          "PATCH",
          `/v1/communities/${community.publicId}/directory`,
          learners.alice!.headers,
          { enabled: true },
        )
      ).status,
    ).toBeGreaterThanOrEqual(401);
  });

  it("validates profile fields and keeps their ids across edits", async () => {
    expect(
      (await setDirectory({ profileFields: [{ label: "Role", type: "select", options: [] }] }))
        .status,
    ).toBe(400);
    expect(
      (
        await setDirectory({
          profileFields: [
            { label: "Role", type: "text" },
            { label: "role", type: "text" },
          ],
        })
      ).status,
    ).toBe(400);
    const first = await setDirectory({
      enabled: true,
      profileFields: [
        { label: "Company", type: "text" },
        { label: "Track", type: "select", options: ["Design", "Code"] },
      ],
    });
    expect(first.status).toBe(200);
    const fields = (first.body as { profileFields: Array<{ id: string; label: string }> })
      .profileFields;
    expect(fields.map((field) => field.label)).toEqual(["Company", "Track"]);
    const again = await setDirectory({
      profileFields: [
        { id: fields[0]!.id, label: "Company", type: "text", options: ["ignored"] },
        { id: fields[1]!.id, label: "Track", type: "select", options: ["Design", "Code"] },
      ],
    });
    expect(again.body).toMatchObject({
      enabled: true,
      profileFields: [
        { id: fields[0]!.id, options: [] },
        { id: fields[1]!.id, options: ["Design", "Code"] },
      ],
    });
  });

  it("lists only members who opted in, plus the team", async () => {
    // Nobody opted in yet: only the owner (a team member) shows.
    const before = (await directory(learners.bob!.headers)).body as Directory;
    expect(before.items).toHaveLength(1);
    expect(before.items[0]).toMatchObject({
      id: learners.owner!.publicId,
      role: "owner",
      team: true,
    });

    expect((await setOwnProfile("alice", { showInDirectory: true })).status).toBe(200);
    const listed = await names(learners.bob!.headers);
    expect(listed).toContain("Alice Archer");
    expect(listed).not.toContain("Bob Builder");
  });

  it("never shows pending, rejected, paused or expired members, even opted in", async () => {
    for (const who of ["carol", "dave", "erin"]) {
      expect((await setOwnProfile(who, { showInDirectory: true })).status).toBe(200);
    }
    const statuses = { carol: "pending", dave: "rejected", erin: "expired" } as const;
    for (const [who, status] of Object.entries(statuses)) {
      await runtime.db
        .update(schema.learnerMemberships)
        .set({ status })
        .where(
          and(
            eq(
              schema.learnerMemberships.schoolAccountId,
              await accountIdOf(learners[who]!.publicId),
            ),
            eq(schema.learnerMemberships.entityType, "community"),
          ),
        );
    }
    const listed = await names(learners.alice!.headers);
    expect(listed).not.toContain("Carol Cook");
    expect(listed).not.toContain("Dave Diver");
    expect(listed).not.toContain("Erin Expired");
    // And they can't look either.
    for (const who of ["carol", "dave", "erin", "outsider"]) {
      expect((await directory(learners[who]!.headers)).status).toBe(403);
      expect(
        (
          await request(
            "GET",
            `/v1/learner/communities/${community.publicId}/members/${learners.alice!.publicId}`,
            learners[who]!.headers,
          )
        ).status,
      ).toBe(403);
    }
    expect(
      (
        await request(
          "GET",
          `/v1/learner/communities/${community.publicId}/members/${learners.carol!.publicId}`,
          learners.alice!.headers,
        )
      ).status,
    ).toBe(404);
  });

  it("never exposes email addresses", async () => {
    await setOwnProfile("bob", { showInDirectory: true });
    const listing = await directory(learners.alice!.headers);
    const profile = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${learners.bob!.publicId}`,
      learners.alice!.headers,
    );
    expect(profile.status).toBe(200);
    for (const body of [listing.body, profile.body]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain("@studio.test");
      expect(text).not.toContain(world.owner.email);
      expect(text).not.toContain("email");
    }
    await setOwnProfile("bob", { showInDirectory: false });
  });

  it("hides a member who opts out again, but lets them preview their own profile", async () => {
    expect(await names(learners.alice!.headers)).not.toContain("Bob Builder");
    expect(
      (
        await request(
          "GET",
          `/v1/learner/communities/${community.publicId}/members/${learners.bob!.publicId}`,
          learners.alice!.headers,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/v1/learner/communities/${community.publicId}/members/${learners.bob!.publicId}`,
          learners.bob!.headers,
        )
      ).status,
    ).toBe(200);
  });

  it("searches by name and headline, never by email", async () => {
    const updated = await request("PATCH", "/v1/learner/me", learners.alice!.headers, {
      name: "Alice Archer",
      headline: "Designer at Acme",
      location: "Lisbon",
      links: [{ label: "Site", url: "https://alice.example" }],
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      headline: "Designer at Acme",
      location: "Lisbon",
      links: [{ label: "Site", url: "https://alice.example" }],
    });
    expect(await names(learners.bob!.headers, { search: "acme" })).toEqual(["Alice Archer"]);
    expect(await names(learners.bob!.headers, { search: "archer" })).toEqual([
      "Alice Archer",
    ]);
    expect(await names(learners.bob!.headers, { search: "studio.test" })).toEqual([]);
    expect(await names(learners.bob!.headers, { search: "%" })).toEqual([]);
  });

  it("pages through the directory", async () => {
    const first = (await directory(learners.bob!.headers, { limit: "1" })).body as Directory;
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = (
      await directory(learners.bob!.headers, { limit: "1", cursor: first.nextCursor! })
    ).body as Directory;
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect((await directory(learners.bob!.headers, { cursor: "garbage" })).status).toBe(400);
  });

  it("filters by plan only for the team unless the owner allows it", async () => {
    const asBob = (await directory(learners.bob!.headers)).body as Directory;
    expect(asBob.filters.plans).toEqual([]);
    expect(
      (await directory(learners.bob!.headers, { planId: insidersPlanId })).status,
    ).toBe(403);

    const asOwner = (await directory(learners.owner!.headers)).body as Directory;
    expect(asOwner.filters.plans.map((plan) => plan.name)).toEqual(["Basic", "Insiders"]);
    expect(await names(learners.owner!.headers, { planId: insidersPlanId })).toEqual([
      "Alice Archer",
    ]);

    expect((await setDirectory({ membersCanFilterByPlan: true })).status).toBe(200);
    expect(await names(learners.bob!.headers, { planId: insidersPlanId })).toEqual([
      "Alice Archer",
    ]);
    expect(await names(learners.bob!.headers, { planId: basicPlanId })).toEqual([]);
    expect((await directory(learners.bob!.headers, { planId: "nope" })).status).toBe(400);
    await setDirectory({ membersCanFilterByPlan: false });
  });

  it("filters by the spaces the viewer can open", async () => {
    const asBob = (await directory(learners.bob!.headers)).body as Directory;
    const bobSpaces = asBob.filters.spaces.map((space) => space.name);
    expect(bobSpaces).toContain("Hangout");
    expect(bobSpaces).not.toContain("Insiders lounge");
    expect(
      (await directory(learners.bob!.headers, { spaceId: loungeSpaceId })).status,
    ).toBe(404);
    const asAlice = (await directory(learners.alice!.headers)).body as Directory;
    const aliceSpaces = asAlice.filters.spaces.map((space) => space.name);
    expect(aliceSpaces).toContain("Hangout");
    expect(await names(learners.alice!.headers, { spaceId: hangoutSpaceId })).toContain(
      "Alice Archer",
    );
  });

  it("never offers members a space that only some plans open", async () => {
    // Alice can open the Insiders lounge, but filtering by it would reveal
    // who is on the Insiders plan.
    const asAlice = (await directory(learners.alice!.headers)).body as Directory;
    expect(asAlice.filters.spaces.map((space) => space.name)).not.toContain(
      "Insiders lounge",
    );
    const refused = await directory(learners.alice!.headers, { spaceId: loungeSpaceId });
    const unknown = await directory(learners.alice!.headers, { spaceId: "spc_nope" });
    expect(refused.status).toBe(404);
    expect(refused).toEqual(unknown);
    // The team keeps every space.
    const asOwner = (await directory(learners.owner!.headers)).body as Directory;
    expect(asOwner.filters.spaces.map((space) => space.name)).toContain("Insiders lounge");
    const inLounge = await names(learners.owner!.headers, { spaceId: loungeSpaceId });
    expect(inLounge).toContain("Alice Archer");
    // The owner reaches every community space through the team role.
    expect(inLounge).toHaveLength(2);
  });

  it("shows links, location and custom field answers on a profile", async () => {
    const settings = (
      await request("GET", `/v1/communities/${community.publicId}/directory`, admin)
    ).body as { profileFields: Array<{ id: string; label: string }> };
    const [company, track] = settings.profileFields;
    expect(
      (await setOwnProfile("alice", { customFields: { nope: "x" } })).status,
    ).toBe(400);
    expect(
      (await setOwnProfile("alice", { customFields: { [track!.id]: "Cooking" } })).status,
    ).toBe(400);
    const saved = await setOwnProfile("alice", {
      customFields: { [company!.id]: "Acme", [track!.id]: "Design" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      showInDirectory: true,
      customFields: { [company!.id]: "Acme", [track!.id]: "Design" },
    });
    const profile = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${learners.alice!.publicId}`,
      learners.bob!.headers,
    );
    expect(profile.status).toBe(200);
    expect(profile.body).toMatchObject({
      name: "Alice Archer",
      headline: "Designer at Acme",
      location: "Lisbon",
      links: [{ label: "Site", url: "https://alice.example" }],
      customFields: [
        { label: "Company", value: "Acme" },
        { label: "Track", value: "Design" },
      ],
      recentPosts: [],
    });

    // A removed field disappears from profiles.
    await setDirectory({
      profileFields: [{ id: company!.id, label: "Company", type: "text" }],
    });
    const after = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${learners.alice!.publicId}`,
      learners.bob!.headers,
    );
    expect((after.body as { customFields: unknown[] }).customFields).toEqual([
      { id: company!.id, label: "Company", value: "Acme" },
    ]);
    // And the stored answers to it are gone, not just hidden.
    const [stored] = await runtime.db
      .select({ customFields: schema.communityMemberProfiles.customFields })
      .from(schema.communityMemberProfiles)
      .where(
        eq(
          schema.communityMemberProfiles.schoolAccountId,
          await accountIdOf(learners.alice!.publicId),
        ),
      );
    expect(stored!.customFields).toEqual({ [company!.id]: "Acme" });
  });

  it("lists recent posts only from spaces the viewer can open", async () => {
    for (const [spaceId, title] of [
      [hangoutSpaceId, "Open hello"],
      [loungeSpaceId, "Insiders only"],
    ] as const) {
      const post = await request(
        "POST",
        `/v1/learner/spaces/${spaceId}/posts`,
        learners.alice!.headers,
        { title, content: "Hi all" },
      );
      expect(post.status).toBe(201);
    }
    const asBob = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${learners.alice!.publicId}`,
      learners.bob!.headers,
    );
    expect(
      (asBob.body as { recentPosts: Array<{ title: string; spaceId: string }> }).recentPosts,
    ).toEqual([expect.objectContaining({ title: "Open hello", spaceId: hangoutSpaceId })]);
    const asAlice = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members/${learners.alice!.publicId}`,
      learners.alice!.headers,
    );
    expect(
      (asAlice.body as { recentPosts: Array<{ title: string }> }).recentPosts
        .map((post) => post.title)
        .sort(),
    ).toEqual(["Insiders only", "Open hello"]);
  });

  it("shows the profile to the team in the admin member list", async () => {
    const response = await request(
      "GET",
      `/v1/communities/${community.publicId}/members?search=alice`,
      admin,
    );
    expect(response.status).toBe(200);
    expect((response.body as { items: unknown[] }).items[0]).toMatchObject({
      profile: {
        headline: "Designer at Acme",
        location: "Lisbon",
        showInDirectory: true,
        links: [{ label: "Site", url: "https://alice.example" }],
        customFields: [{ label: "Company", value: "Acme" }],
      },
    });
  });

  it("refuses unsafe or too many profile links", async () => {
    const patch = (links: unknown) =>
      request("PATCH", "/v1/learner/me", learners.bob!.headers, {
        name: "Bob Builder",
        links,
      });
    expect((await patch([{ label: "x", url: "javascript:alert(1)" }])).status).toBe(400);
    expect((await patch([{ label: "x", url: "ftp://files.example" }])).status).toBe(400);
    expect((await patch([{ label: "x", url: "example.com" }])).status).toBe(400);
    expect((await patch([{ label: "", url: "https://example.com" }])).status).toBe(400);
    expect(
      (
        await patch(
          Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, url: "https://e.example" })),
        )
      ).status,
    ).toBe(400);
    expect((await patch([{ label: "Blog", url: "http://bob.example/blog" }])).status).toBe(
      200,
    );
  });

  it("shows nothing again when the owner turns the directory off", async () => {
    await setDirectory({ enabled: false });
    expect((await directory(learners.alice!.headers)).status).toBe(404);
    expect((await directory(learners.owner!.headers)).status).toBe(404);
    await setDirectory({ enabled: true });
  });

  it("keeps each school's directory to itself", async () => {
    const [communityB] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolB.id));
    // School A's learner asks for school A's community through school B.
    const crossed = await request(
      "GET",
      `/v1/learner/communities/${community.publicId}/members`,
      { ...learners.alice!.headers, "x-school-id": world.schoolB.publicId },
    );
    expect(crossed.status).not.toBe(200);
    if (communityB) {
      const other = await request(
        "GET",
        `/v1/learner/communities/${communityB.publicId}/members`,
        learners.alice!.headers,
      );
      expect(other.status).toBe(404);
    }
    // A school B account with a profile row never shows in school A.
    const outsiderB = await signUp("Bea Other", "bea@other.test", world.schoolB.publicId);
    const beaId = await accountIdOf(outsiderB.publicId);
    await runtime.db.insert(schema.communityMemberProfiles).values({
      id: uuidv7(),
      schoolId: world.schoolB.id,
      communityId: community.id,
      schoolAccountId: beaId,
      showInDirectory: true,
      customFields: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(await names(learners.alice!.headers)).not.toContain("Bea Other");
  });
});

describe("profile helpers", () => {
  const fields = [
    { id: "a", label: "Company", type: "text" as const, options: [] },
    { id: "b", label: "Track", type: "select" as const, options: ["Design", "Code"] },
  ];

  it("checks answers against the fields", () => {
    expect(validateProfileFieldAnswers(fields, { a: " Acme ", b: "Code" })).toEqual({
      ok: true,
      value: { a: "Acme", b: "Code" },
    });
    expect(validateProfileFieldAnswers(fields, { a: "", b: " " })).toEqual({
      ok: true,
      value: {},
    });
    expect(validateProfileFieldAnswers(fields, { c: "x" }).ok).toBe(false);
    expect(validateProfileFieldAnswers(fields, { b: "code" }).ok).toBe(false);
    expect(validateProfileFieldAnswers(fields, { a: "x".repeat(201) }).ok).toBe(false);
  });

  it("shows answers in field order, skipping stale ones", () => {
    expect(profileFieldValues(fields, { b: "Design", a: "Acme", gone: "x" })).toEqual([
      { id: "a", label: "Company", value: "Acme" },
      { id: "b", label: "Track", value: "Design" },
    ]);
    expect(profileFieldValues(fields, { b: "Removed option" })).toEqual([]);
    expect(profileFieldValues(fields, null)).toEqual([]);
  });

  it("keeps known field ids and drops options from text fields", () => {
    let n = 0;
    const next = normalizeProfileFields(
      [
        { id: "a", label: " Company ", type: "text", options: ["x"] },
        { id: "forged", label: "New", type: "select", options: [" One "] },
      ],
      fields,
      () => `new${++n}`,
    );
    expect(next).toEqual([
      { id: "a", label: "Company", type: "text", options: [] },
      { id: "new1", label: "New", type: "select", options: ["One"] },
    ]);
  });

  it("drops stored links that are not http(s)", () => {
    expect(
      safeProfileLinks([
        { label: "ok", url: "https://a.example" },
        { label: "bad", url: "javascript:alert(1)" },
        { label: "", url: "https://b.example" },
        "junk",
      ]),
    ).toEqual([{ label: "ok", url: "https://a.example" }]);
    expect(safeProfileLinks(null)).toEqual([]);
  });
});
