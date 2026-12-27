import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { contactPageIsValid, contactTagsAreValid } from "./contacts.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { matchingTemplates } from "./sendlit-service.js";
import {
  jsonResponse,
  sendLitSegment,
  sendLitSequence,
  sendLitTemplate,
} from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

describe("input rules", () => {
  it("accepts contact tags an import would, and no empty ones", () => {
    expect(contactTagsAreValid(undefined)).toBe(true);
    expect(contactTagsAreValid([])).toBe(true);
    expect(contactTagsAreValid(["vip", "a".repeat(100)])).toBe(true);
    expect(contactTagsAreValid([""])).toBe(false);
    expect(contactTagsAreValid(["vip", "  "])).toBe(false);
    expect(contactTagsAreValid(["a".repeat(101)])).toBe(false);
    expect(contactTagsAreValid(Array.from({ length: 101 }, (_, i) => `t${i}`))).toBe(false);
  });

  it("refuses contact pages no list can reach", () => {
    expect(contactPageIsValid({ page: 1, rowsPerPage: 20 })).toBe(true);
    expect(contactPageIsValid({ page: 5_000_000, rowsPerPage: 100 })).toBe(true);
    expect(contactPageIsValid({ page: 1e18, rowsPerPage: 20 })).toBe(false);
    expect(contactPageIsValid({ page: Number.NaN, rowsPerPage: 20 })).toBe(false);
    expect(contactPageIsValid({ page: 0, rowsPerPage: 20 })).toBe(false);
    expect(contactPageIsValid({ page: 1.5, rowsPerPage: 20 })).toBe(false);
    expect(contactPageIsValid({ page: 1, rowsPerPage: 0 })).toBe(false);
    expect(contactPageIsValid({ page: 1, rowsPerPage: 101 })).toBe(false);
  });

  it("searches templates by title, up to the limit", () => {
    const items = [{ title: "Welcome" }, { title: "Weekly news" }, { title: "Sale" }];
    expect(matchingTemplates(items, {})).toEqual(items);
    expect(matchingTemplates(items, { search: " WE " })).toEqual(items.slice(0, 2));
    expect(matchingTemplates(items, { search: "we", limit: 1 })).toEqual(items.slice(0, 1));
    expect(matchingTemplates(items, { search: "nothing" })).toEqual([]);
  });
});

describe("mailing requests", () => {
  let runtime: Runtime;
  let headers: Record<string, string>;
  const originalFetch = globalThis.fetch;
  const originalServer = process.env.SENDLIT_SERVER;
  const calls: { method: string; path: string }[] = [];

  beforeAll(async () => {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY =
      "test-secret-that-is-at-least-thirty-two-characters";
    process.env.SENDLIT_SERVER = "http://sendlit.test";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    await runtime.db.insert(schema.schoolIntegrations).values({
      id: crypto.randomUUID(),
      schoolId: world.schoolA.id,
      provider: "sendlit",
      server: "http://sendlit.test",
      externalId: world.schoolA.publicId,
      remoteTeamId: "team_school_a",
      encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
      status: "ready",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      const method = init?.method ?? "GET";
      calls.push({ method, path: pathname });
      if (pathname === "/segments/seg_1") {
        return method === "DELETE"
          ? new Response(null, { status: 204 })
          : jsonResponse(sendLitSegment());
      }
      if (pathname.startsWith("/segments/")) {
        // Deleting a segment that isn't there succeeds; reading it doesn't.
        return method === "DELETE"
          ? new Response(null, { status: 204 })
          : jsonResponse({ error: "segment_not_found" }, 404);
      }
      if (pathname === "/templates") {
        return jsonResponse([
          sendLitTemplate({ title: "Welcome" }),
          sendLitTemplate({ templateId: "tmpl_2", title: "Sale" }),
        ]);
      }
      if (pathname === "/templates/tmpl_old") {
        // A template whose content no longer validates can only be deleted.
        return method === "DELETE"
          ? new Response(null, { status: 204 })
          : jsonResponse({ error: "Template content is invalid" }, 422);
      }
      if (pathname === "/templates/ghost") {
        return method === "DELETE"
          ? new Response(null, { status: 204 })
          : jsonResponse({ error: "Template not found" }, 404);
      }
      if (pathname.startsWith("/templates/")) {
        return method === "DELETE"
          ? new Response(null, { status: 204 })
          : jsonResponse(sendLitTemplate());
      }
      if (pathname.startsWith("/sequences/")) return jsonResponse(sendLitSequence());
      return jsonResponse({ items: [], total: 0 });
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    if (originalServer === undefined) delete process.env.SENDLIT_SERVER;
    else process.env.SENDLIT_SERVER = originalServer;
    await runtime?.close();
  });

  const send = (method: string, path: string, body?: Record<string, unknown>) =>
    dispatch(runtime, { method, path, headers, body });

  it("answers 404 when deleting a segment that doesn't exist", async () => {
    expect((await send("DELETE", "/v1/contact-segments/ghost")).status).toBe(404);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect((await send("DELETE", "/v1/contact-segments/seg_1")).status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "DELETE", path: "/segments/seg_1" });
  });

  it("answers 404 when deleting an email template that doesn't exist", async () => {
    const templates = "/v1/school/mails/templates";
    calls.length = 0;
    expect((await send("DELETE", `${templates}/ghost`)).status).toBe(404);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    for (const id of ["tmpl_1", "tmpl_old"]) {
      expect((await send("DELETE", `${templates}/${id}`)).status).toBe(204);
      expect(calls.at(-1)).toEqual({ method: "DELETE", path: `/templates/${id}` });
    }
  });

  it("answers 404 for an ID the mailing service could never have made", async () => {
    calls.length = 0;
    for (const id of ["a%20b", "a'b", "a=b", "%C3%A9", "a%20'b"]) {
      for (const [method, path, body] of [
        ["GET", `/v1/contact-segments/${id}`],
        ["GET", `/v1/contact-segments/${id}/members`],
        ["PATCH", `/v1/contact-segments/${id}`, { name: "New" }],
        ["DELETE", `/v1/contact-segments/${id}`],
        ["GET", `/v1/school/mails/sequences/${id}`],
        ["GET", `/v1/school/mails/sequences/${id}/stats`],
        ["GET", `/v1/school/mails/sequences/${id}/subscribers`],
        ["DELETE", `/v1/school/mails/sequences/${id}`],
        ["GET", `/v1/school/mails/templates/${id}`],
        ["PATCH", `/v1/school/mails/templates/${id}`, { title: "New" }],
        ["DELETE", `/v1/school/mails/templates/${id}`],
      ] as const) {
        const response = await send(method, path, body);
        expect(`${method} ${path} ${response.status}`).toBe(`${method} ${path} 404`);
        expect(response.body).toMatchObject({ code: "not_found" });
        expect(JSON.stringify(response.body)).not.toMatch(/sendlit|unavailable|rejected/i);
      }
    }
    expect(calls).toEqual([]);
  });

  it("filters the template list", async () => {
    const titles = async (query: string) => {
      const response = await send("GET", `/v1/school/mails/templates${query}`);
      expect(response.status).toBe(200);
      return (response.body as { items: { title: string }[] }).items.map((t) => t.title);
    };
    expect(await titles("")).toEqual(["Welcome", "Sale"]);
    expect(await titles("?search=sal")).toEqual(["Sale"]);
    expect(await titles("?limit=1")).toEqual(["Welcome"]);
    expect((await send("GET", "/v1/school/mails/templates?limit=0")).status).toBe(400);
  });

  it("refuses template fields that can't change and an empty sequence title", async () => {
    const template = "/v1/school/mails/templates/tmpl_1";
    for (const [field, value] of [
      ["purpose", "transactional"],
      ["thumbnail", "https://example.com/a.png"],
    ] as const) {
      const refused = await send("PATCH", template, { title: "New", [field]: value });
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({
        details: { reason: "template_field_not_editable", field },
      });
    }
    expect((await send("PATCH", template, { title: "New" })).status).toBe(200);

    const sequence = "/v1/school/mails/sequences/seq_1";
    const untitled = await send("PATCH", sequence, { title: "  " });
    expect(untitled.status).toBe(400);
    expect(untitled.body).toMatchObject({ details: { reason: "title_required" } });
    expect((await send("PATCH", sequence, { title: "Welcome" })).status).toBe(200);
  });

  it("refuses contact pages out of reach and empty tags", async () => {
    const page = "page=1000000000000000000";
    expect((await send("GET", `/v1/contacts?${page}`)).status).toBe(400);
    expect((await send("GET", `/v1/contact-segments/seg_1/members?${page}`)).status).toBe(400);
    expect((await send("GET", "/v1/contacts?page=3")).status).toBe(200);

    const [account] = await runtime.db
      .select({ publicId: schema.schoolAccounts.publicId })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "member@example.com"))
      .limit(1);
    const marketing = `/v1/contacts/${account?.publicId ?? "cnt_none"}/marketing`;
    expect((await send("PATCH", marketing, { tags: [""] })).status).toBe(400);
  });
});
