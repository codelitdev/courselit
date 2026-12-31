import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { importedSignupDate } from "./contacts.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import { jsonResponse } from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

type Call = { url: string; method: string; body?: any };
const originalFetch = globalThis.fetch;
const originalServer = process.env.SENDLIT_SERVER;
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalServer === undefined) delete process.env.SENDLIT_SERVER;
  else process.env.SENDLIT_SERVER = originalServer;
});

function mockSendLit(handler: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return calls;
}

async function setup() {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    "test-secret-that-is-at-least-thirty-two-characters";
  process.env.SENDLIT_SERVER = "http://sendlit.test";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const created = await createSchool(
    runtime.db,
    {
      name: "Import School",
      subdomain: "import-school",
      locale: "en",
      currency: "USD",
      principalId: world.owner.id,
      requestId: "req_import",
    },
    clock,
  );
  if (!created.ok) throw new Error("School creation failed");
  const [school] = await runtime.db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.publicId, created.value.id));
  await runtime.db
    .update(schema.schoolIntegrations)
    .set({
      status: "ready",
      remoteTeamId: "team_import",
      encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
      server: "http://sendlit.test",
    })
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, school!.id),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    );
  const headers = {
    cookie: world.owner.sessionCookie,
    "x-school-id": created.value.id,
    "content-type": "application/json",
  };
  const account = (email: string) =>
    runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, school!.id),
          eq(schema.schoolAccounts.email, email),
        ),
      )
      .then((rows) => rows[0]);
  return { runtime, headers, account };
}

describe("contact import", () => {
  it("imports through the mailing service, then creates and links school accounts", async () => {
    const { runtime, headers, account } = await setup();
    mockSendLit(() => jsonResponse({}));
    for (const email of ["old@example.com", "gone@example.com"]) {
      const res = await dispatch(runtime, {
        method: "POST",
        path: "/v1/contacts",
        headers,
        body: { email, subscribedToUpdates: false },
      });
      expect(res.status).toBe(201);
    }
    const gone = await account("gone@example.com");
    await runtime.db
      .update(schema.schoolAccounts)
      .set({ status: "deletion_pending" })
      .where(eq(schema.schoolAccounts.id, gone!.id));
    const jobsBefore = await runtime.db.select().from(schema.integrationOutboxJobs);

    const calls = mockSendLit(() =>
      jsonResponse({
        importId: "imp_1",
        contacts: [
          { row: 2, email: "new@example.com", contactId: "c_new" },
          { row: 3, email: "old@example.com", contactId: "c_old" },
        ],
        created: 1,
        updated: 1,
        unchanged: 0,
        suppressed: 0,
        skipped: [
          { row: 5, email: "bad", reason: "invalid_email" },
          { row: 6, email: "new@example.com", reason: "duplicate" },
        ],
      }),
    );
    const res = await dispatch(runtime, {
      method: "POST",
      path: "/v1/contacts/import",
      headers,
      body: {
        contacts: [
          {
            row: 2,
            email: "New@Example.com",
            name: "New Person",
            customFields: { plan: "pro", "courselit.productIds": ["prod_x"] },
          },
          { row: 3, email: "old@example.com", customFields: { plan: "free" } },
          { row: 6, email: "new@example.com", name: "Duplicate Row" },
          { row: 4, email: "gone@example.com" },
          { row: 5, email: "bad" },
        ],
        tags: ["imported"],
        consentConfirmed: true,
        source: "contacts.csv",
      },
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      created: 1,
      updated: 1,
      unchanged: 0,
      suppressed: 0,
      skipped: [
        { row: 4, email: "gone@example.com", reason: "deletion_pending" },
        { row: 5, email: "bad", reason: "invalid_email" },
        { row: 6, email: "new@example.com", reason: "duplicate" },
      ],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "http://sendlit.test/contacts/import",
    });
    const sent = calls[0]!.body;
    expect(sent).toMatchObject({
      tags: ["imported"],
      consentConfirmed: true,
      source: "contacts.csv",
      consent: { source: "admin_contact_import" },
    });
    expect(sent.contacts.map((row: { row: number }) => row.row)).toEqual([2, 3, 6, 5]);
    // New to CourseLit: CourseLit's own fields, never the file's.
    expect(sent.contacts[0].customFields).toEqual({
      plan: "pro",
      "courselit.productIds": [],
      "courselit.isCommunityMember": false,
      "courselit.permissions": [],
      "courselit.signedUp": "2026-03-01T00:00:00.000Z",
    });
    // Already a contact: its CourseLit fields are already synced.
    expect(sent.contacts[1].customFields).toEqual({ plan: "free" });

    expect(await account("new@example.com")).toMatchObject({
      displayName: "New Person",
      sendlitContactId: "c_new",
      learnerRegisteredAt: null,
      status: "active",
    });
    expect((await account("old@example.com"))?.sendlitContactId).toBe("c_old");
    expect(await account("bad")).toBeUndefined();
    const jobsAfter = await runtime.db.select().from(schema.integrationOutboxJobs);
    expect(jobsAfter).toHaveLength(jobsBefore.length);
    await runtime.close();
  });

  it("keeps the signup dates in the file (#1359)", async () => {
    const { runtime, headers, account } = await setup();
    const rows = [
      { row: 2, email: "dated@example.com", createdAt: "2025-03-04" },
      { row: 3, email: "opted@example.com", optedInAt: "2024-01-02T03:04:05Z" },
      { row: 4, email: "vague@example.com", createdAt: "notadate" },
      { row: 5, email: "dated@example.com", createdAt: "2020-01-01" },
    ];
    const calls = mockSendLit(() =>
      jsonResponse({
        importId: "imp_2",
        contacts: rows
          .slice(0, 3)
          .map(({ row, email }) => ({ row, email, contactId: `c_${row}` })),
        created: 3,
        updated: 0,
        unchanged: 0,
        suppressed: 0,
        skipped: [{ row: 5, email: "dated@example.com", reason: "duplicate" }],
      }),
    );
    const res = await dispatch(runtime, {
      method: "POST",
      path: "/v1/contacts/import",
      headers,
      body: { contacts: rows, consentConfirmed: true },
    });
    expect(res.status).toBe(200);
    const expected = [
      ["dated@example.com", "2025-03-04T00:00:00.000Z"],
      ["opted@example.com", "2024-01-02T03:04:05.000Z"],
      ["vague@example.com", "2026-03-01T00:00:00.000Z"],
    ];
    for (const [index, [email, date]] of expected.entries()) {
      // Both what the contact list shows and what the filter uses.
      expect((await account(email!))?.createdAt.toISOString()).toBe(date);
      expect(calls[0]!.body.contacts[index].customFields["courselit.signedUp"]).toBe(
        date,
      );
    }
    await runtime.close();
  });

  it("refuses subscribed rows without consent confirmation", async () => {
    const { runtime, headers, account } = await setup();
    mockSendLit(() => jsonResponse({ error: "consent_confirmation_required" }, 400));
    const res = await dispatch(runtime, {
      method: "POST",
      path: "/v1/contacts/import",
      headers,
      body: { contacts: [{ email: "new@example.com" }] },
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: "validation_failed",
      details: { reason: "consent_confirmation_required" },
    });
    expect(await account("new@example.com")).toBeUndefined();
    await runtime.close();
  });
});

describe("importedSignupDate", () => {
  const now = new Date("2026-03-01T00:00:00.000Z");
  const read = (createdAt?: string, optedInAt?: string) =>
    importedSignupDate({ createdAt, optedInAt }, now).toISOString().slice(0, 10);

  it("prefers the signup date, then the opt-in date, then the import", () => {
    expect(read("2025-03-04", "2025-04-05")).toBe("2025-03-04");
    expect(read(" ", "2025-04-05")).toBe("2025-04-05");
    expect(read("notadate", "2025-04-05")).toBe("2025-04-05");
    expect(read()).toBe("2026-03-01");
  });

  it("ignores a date in the future", () => {
    expect(read("2027-01-01")).toBe("2026-03-01");
  });
});
