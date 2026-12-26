import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import {
  jsonResponse,
  sendLitContact,
  sendLitSegment,
} from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

type Runtime = Awaited<ReturnType<typeof createPgliteRuntime>>;
type Call = { url: URL; method: string };

const saved = { fetch: globalThis.fetch, server: process.env.SENDLIT_SERVER };
let runtime: Runtime;
let headers: Record<string, string>;
let schoolId: string;
let calls: Call[] = [];
let respond: (call: Call) => Response;

const LEARNERS = ["ana@example.com", "ben@example.com"];

async function setMailReady(ready: boolean) {
  await runtime.db
    .update(schema.schoolIntegrations)
    .set({ status: ready ? "ready" : "pending" })
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    );
}

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    "test-secret-that-is-at-least-thirty-two-characters";
  process.env.SENDLIT_SERVER = "http://sendlit.test";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: new URL(String(input)), method: init?.method ?? "GET" };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  schoolId = world.schoolA.id;
  headers = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const integration = {
    status: "ready" as const,
    remoteTeamId: "team_queries",
    encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
    server: "http://sendlit.test",
  };
  await runtime.db
    .insert(schema.schoolIntegrations)
    .values({
      id: crypto.randomUUID(),
      schoolId,
      provider: "sendlit",
      externalId: `courselit:${schoolId}`,
      createdAt: clock.now(),
      updatedAt: clock.now(),
      ...integration,
    })
    .onConflictDoUpdate({
      target: [schema.schoolIntegrations.schoolId, schema.schoolIntegrations.provider],
      set: integration,
    });
  respond = () => jsonResponse({}, 500);
  for (const email of LEARNERS) {
    await dispatch(runtime, {
      method: "POST",
      path: "/v1/contacts",
      headers,
      body: { email, subscribedToUpdates: false },
    });
  }
});

beforeEach(async () => {
  calls = [];
  respond = () => jsonResponse({ items: [], total: 0 });
  await setMailReady(true);
});

afterAll(async () => {
  if (saved.server === undefined) delete process.env.SENDLIT_SERVER;
  else process.env.SENDLIT_SERVER = saved.server;
  // Closing puts back the fetch the runtime was made with, which is the fake.
  await runtime.close();
  globalThis.fetch = saved.fetch;
});

const call = (method: string, path: string, body?: unknown) =>
  dispatch(runtime, { method, path, headers, ...(body ? { body } : {}) });

describe("listing contacts by segment or filter (#1341)", () => {
  const list = (query: Record<string, string>) =>
    call("GET", `/v1/contacts?${new URLSearchParams(query)}`);
  const tagFilter = JSON.stringify({
    version: 1,
    aggregator: "and",
    filters: [{ name: "tag", condition: "Has", value: "vip" }],
  });

  it("answers 404 for a segment the mail service doesn't know", async () => {
    respond = () => jsonResponse({ error: "Segment not found" }, 404);
    const res = await list({ segmentId: "seg_unknown" });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "not_found" });
  });

  it.each([
    ["broken JSON", "{bad"],
    ["no conditions list", '{"aggregator":"and"}'],
    ["an unknown condition", '{"aggregator":"and","filters":[{"name":"age"}]}'],
    [
      "an unreadable date",
      '{"aggregator":"and","filters":[{"name":"signedUp","condition":"Before","value":"yesterday"}]}',
    ],
  ])("answers 400 for a filter with %s", async (_name, filter) => {
    for (const ready of [true, false]) {
      await setMailReady(ready);
      const res = await list({ filter });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed" });
    }
    expect(calls).toHaveLength(0);
  });

  it("answers 400 when the mail service refuses the request", async () => {
    respond = () => jsonResponse({ error: "Invalid filter" }, 400);
    expect((await list({ filter: tagFilter })).status).toBe(400);
  });

  it.each([{ segmentId: "seg_1" }, { filter: tagFilter }] as Record<string, string>[])(
    "never answers with everyone when %p can't be applied",
    async (query) => {
      respond = () => jsonResponse({ error: "down" }, 503);
      const down = await list(query);
      expect(down.status).toBe(500);
      expect(down.body).toMatchObject({ code: "internal_error" });

      await setMailReady(false);
      const notReady = await list(query);
      expect(notReady.status).toBe(409);
      expect(notReady.body).toMatchObject({ details: { reason: "email_not_ready" } });
    },
  );

  it("still lists contacts from the database during an outage", async () => {
    const everyone = JSON.stringify({ aggregator: "and", filters: [] });
    const queries: Record<string, string>[] = [
      { q: "ana@" },
      { q: "ana@", filter: everyone },
    ];
    for (const query of queries) {
      respond = () => jsonResponse({ error: "down" }, 503);
      const down = await list(query);
      expect(down.status).toBe(200);
      expect(
        (down.body as { items: { email: string }[] }).items.map((item) => item.email),
      ).toEqual(["ana@example.com"]);
    }
  });

  it("applies the filter and the segment when the mail service answers", async () => {
    respond = () =>
      jsonResponse({ items: [sendLitContact({ email: "ana@example.com" })], total: 1 });
    const res = await list({ filter: tagFilter, segmentId: "seg_1" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 1, items: [{ email: "ana@example.com" }] });
    expect(calls[0]!.url.searchParams.get("segmentId")).toBe("seg_1");
    expect(JSON.parse(calls[0]!.url.searchParams.get("filter")!)).toEqual({
      aggregator: "and",
      filters: [{ name: "tag", condition: "is", value: "vip" }],
    });
  });
});

describe("previewing a contact filter (#1338)", () => {
  const signedUp = (value: string) => ({
    aggregator: "and",
    filters: [{ name: "signedUp", condition: "Before", value }],
  });

  it.each(["yesterday", ""])("answers 400 for the date %p", async (value) => {
    for (const body of [
      { filter: signedUp(value) },
      { filter: signedUp("2026-01-31"), excludeFilter: signedUp(value) },
    ]) {
      const res = await call("POST", "/v1/contacts/filter-preview", body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed" });
    }
    expect(calls).toHaveLength(0);
  });

  it("accepts a valid date, and reports a mail service failure as one", async () => {
    const body = { filter: signedUp("2026-01-31") };
    expect((await call("POST", "/v1/contacts/filter-preview", body)).status).toBe(200);
    respond = () => jsonResponse({ error: "down" }, 503);
    expect((await call("POST", "/v1/contacts/filter-preview", body)).status).toBe(500);
  });
});

describe("saving a segment under a name in use (#1339)", () => {
  const body = { name: "VIP", filter: { aggregator: "and", filters: [] } };

  it.each([
    ["creating", "POST", "/v1/contact-segments", 201],
    ["renaming", "PATCH", "/v1/contact-segments/seg_1", 200],
  ] as const)("%s answers 409 with a reason", async (_name, method, path, ok) => {
    respond = () =>
      jsonResponse({ error: "A segment with this name already exists" }, 409);
    const taken = await call(method, path, body);
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({
      code: "conflict",
      details: { reason: "segment_name_taken" },
    });

    respond = () => jsonResponse({ error: "down" }, 503);
    expect((await call(method, path, body)).status).toBe(500);
    respond = () => jsonResponse(sendLitSegment({ name: "VIP" }), ok);
    expect((await call(method, path, body)).status).toBe(ok);
  });
});

describe("the audit log of segments and tags (#1366)", () => {
  const actionsFor = async (resourceType: string) =>
    (
      await runtime.db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.resourceType, resourceType))
    ).map((row) => `${row.action} ${row.resourceId}`);

  beforeEach(async () => {
    await runtime.db.delete(schema.auditEvents);
  });

  it("records a segment created, changed and deleted, not a failed change", async () => {
    const body = { name: "VIP", filter: { aggregator: "and", filters: [] } };
    respond = () => jsonResponse({ error: "down" }, 503);
    await call("PATCH", "/v1/contact-segments/seg_1", body);
    await call("DELETE", "/v1/contact-segments/seg_1");
    await call("POST", "/v1/contact-segments", body);
    expect(await actionsFor("segment")).toEqual([]);

    const segment = sendLitSegment({ name: "VIP" });
    respond = () => jsonResponse(segment);
    expect((await call("POST", "/v1/contact-segments", body)).status).toBe(201);
    expect((await call("PATCH", "/v1/contact-segments/seg_1", body)).status).toBe(200);
    expect((await call("DELETE", "/v1/contact-segments/seg_1")).status).toBe(200);
    expect((await actionsFor("segment")).sort()).toEqual([
      `segment.created ${segment.segmentId}`,
      "segment.deleted seg_1",
      "segment.updated seg_1",
    ]);
  });

  it("records a tag renamed and deleted, not a failed change", async () => {
    respond = () => jsonResponse({ error: "down" }, 503);
    await call("PATCH", "/v1/contact-tags/vip", { name: "gold" });
    await call("DELETE", "/v1/contact-tags/vip");
    expect(await actionsFor("tag")).toEqual([]);

    respond = () => jsonResponse({ tag: "gold", updated: 2 });
    expect((await call("PATCH", "/v1/contact-tags/vip", { name: "gold" })).status).toBe(200);
    expect((await call("DELETE", "/v1/contact-tags/gold")).status).toBe(200);
    expect((await actionsFor("tag")).sort()).toEqual(["tag.deleted gold", "tag.renamed vip"]);
  });
});
