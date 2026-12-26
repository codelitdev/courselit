import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import {
  addSequenceEmail,
  assertSequenceEmailsReady,
  emailDelayInMillis,
  isCompleteOrder,
  startSequence,
  updateSequence,
  updateSequenceEmail,
} from "./sendlit-service.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";
import { jsonResponse } from "./sendlit-test-support.js";

const text = (content: string) => ({ blockType: "text", settings: { content } });
const placeholder = {
  content: [text("# Start writing here\n\nAdd your message, links, and call to action.")],
};
const written = { content: [text("Real words")] };

type Email = {
  emailId: string;
  subject: string;
  content: unknown;
  delayInMillis: number;
  published: boolean;
};
const email = (over: Partial<Email> = {}): Email => ({
  emailId: "e1",
  subject: "Hello",
  content: written,
  delayInMillis: 0,
  published: true,
  ...over,
});

function reasonOf(fn: () => void): Record<string, unknown> | null {
  try {
    fn();
  } catch (error) {
    return { message: (error as Error).message };
  }
  return null;
}

describe("assertSequenceEmailsReady", () => {
  it("passes a broadcast with a written email", () => {
    expect(reasonOf(() => assertSequenceEmailsReady({ type: "broadcast", emails: [email()] }))).toBeNull();
  });
  it("rejects a broadcast with no email, a placeholder, or an empty subject", () => {
    expect(reasonOf(() => assertSequenceEmailsReady({ type: "broadcast", emails: [] }))).not.toBeNull();
    expect(reasonOf(() => assertSequenceEmailsReady({ type: "broadcast" }))).not.toBeNull();
    expect(
      reasonOf(() => assertSequenceEmailsReady({ type: "broadcast", emails: [email({ content: placeholder })] })),
    ).not.toBeNull();
    expect(
      reasonOf(() => assertSequenceEmailsReady({ type: "broadcast", emails: [email({ subject: " " })] })),
    ).not.toBeNull();
  });
  it("checks a broadcast email even when it is not marked published", () => {
    expect(
      reasonOf(() =>
        assertSequenceEmailsReady({
          type: "broadcast",
          emails: [email({ published: false, content: placeholder })],
        }),
      ),
    ).not.toBeNull();
  });
  it("only checks published emails of a sequence", () => {
    expect(
      reasonOf(() =>
        assertSequenceEmailsReady({
          type: "sequence",
          emails: [email(), email({ emailId: "e2", published: false, content: placeholder })],
        }),
      ),
    ).toBeNull();
    expect(reasonOf(() => assertSequenceEmailsReady({ type: "sequence", emails: [] }))).toBeNull();
    expect(
      reasonOf(() =>
        assertSequenceEmailsReady({
          type: "sequence",
          emails: [email(), email({ emailId: "e2", content: placeholder })],
        }),
      ),
    ).not.toBeNull();
  });
});

describe("sending through the service", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function setup() {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY = "test-secret-that-is-at-least-thirty-two-characters";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    const created = await createSchool(
      runtime.db,
      {
        name: "Acme School",
        subdomain: "acme-school",
        locale: "en",
        currency: "USD",
        principalId: world.owner.id,
        requestId: "req-1",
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
        remoteTeamId: "team_acme_1",
        encryptedTeamKey: encryptIntegrationSecret("sl_mock_team_key"),
        server: "http://127.0.0.1:4101",
      })
      .where(
        and(
          eq(schema.schoolIntegrations.schoolId, school!.id),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );
    return { runtime, clock, world, schoolId: school!.id };
  }

  function mockService(state: {
    sequence: Record<string, unknown>;
    started: string[];
    patched: unknown[];
  }) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/settings/general")) {
        return jsonResponse({ postalAddress: { line1: "12 Sprite Lane", country: "US" } });
      }
      if (url.endsWith("/sequences/seq_1") && method === "GET") {
        return jsonResponse(state.sequence);
      }
      if (url.endsWith("/sequences/seq_1") && method === "PATCH") {
        state.patched.push(JSON.parse(String(init?.body)));
        return jsonResponse(state.sequence);
      }
      if (url.includes("/emails/e1") && method === "PATCH") {
        state.patched.push(JSON.parse(String(init?.body)));
        // SendLit answers an email update with the whole sequence.
        return jsonResponse({ ...state.sequence, emailsOrder: ["e1"], emails: [email()] });
      }
      if (url.includes("/start")) {
        state.started.push(url);
        return jsonResponse({ status: "active" });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;
  }

  it("refuses to start a broadcast that still has the placeholder body", async () => {
    const { runtime, clock, schoolId } = await setup();
    const state = {
      sequence: { sequenceId: "seq_1", type: "broadcast", emails: [email({ content: placeholder })] },
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    try {
      const result = await startSequence(runtime.db, schoolId, clock, "seq_1");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("validation_failed");
        expect(result.error.safeDetails).toMatchObject({
          problem: "body_placeholder",
          emailId: "e1",
        });
        expect(String(result.error.safeDetails?.reason)).toContain("Start writing here");
      }
      expect(state.started).toHaveLength(0);
    } finally {
      await runtime.close();
    }
  });

  it("only lets an API key change a sequence that isn't running", async () => {
    const { runtime, world, schoolId } = await setup();
    const state = {
      sequence: {} as Record<string, unknown>,
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    try {
      const [school] = await runtime.db
        .select({ publicId: schema.schools.publicId })
        .from(schema.schools)
        .where(eq(schema.schools.id, schoolId));
      const session = {
        cookie: world.owner.sessionCookie,
        "x-school-id": school!.publicId,
      };
      const created = await dispatch(runtime, {
        method: "POST",
        path: "/v1/api-keys",
        headers: session,
        body: { name: "Mail", permissions: ["contacts:read", "contacts:write"] },
      });
      const apiKey = { "x-api-key": (created.body as { key: string }).key };
      const edit = (headers: Record<string, string>) =>
        dispatch(runtime, {
          method: "PATCH",
          path: "/v1/school/mails/sequences/seq_1/emails/e1",
          headers,
          body: { subject: "Changed" },
        });

      state.sequence = { sequenceId: "seq_1", type: "sequence", status: "active", emails: [email()] };
      expect((await edit(apiKey)).status).toBe(409);
      for (const [method, path, body] of [
        ["PATCH", "/v1/school/mails/sequences/seq_1", { title: "Changed" }],
        [
          "POST",
          "/v1/school/mails/sequences/seq_1/emails",
          { subject: "Another", templateId: "system:blank" },
        ],
      ] as const) {
        expect((await dispatch(runtime, { method, path, headers: apiKey, body })).status).toBe(409);
      }
      expect(state.patched).toHaveLength(0);
      expect((await edit(session)).status).toBe(200);

      state.sequence = { ...state.sequence, status: "paused" };
      expect((await edit(apiKey)).status).toBe(200);
      expect(state.patched).toHaveLength(2);
    } finally {
      await runtime.close();
    }
  });

  it("changes an email's wait with delayHours (#1387)", async () => {
    const { runtime, clock, schoolId } = await setup();
    const state = {
      sequence: {
        sequenceId: "seq_1",
        type: "sequence",
        emailsOrder: ["e1"],
        emails: [email()],
      } as Record<string, unknown>,
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    const update = (input: Parameters<typeof updateSequenceEmail>[5]) =>
      updateSequenceEmail(runtime.db, schoolId, clock, "seq_1", "e1", input);
    try {
      expect((await update({ delayHours: 24 })).ok).toBe(true);
      expect((await update({ delayHours: 0 })).ok).toBe(true);
      // The exact wait wins when both are sent.
      expect((await update({ delayHours: 24, delayInMillis: 5 })).ok).toBe(true);
      expect(state.patched).toEqual([
        { delayInMillis: 86_400_000 },
        { delayInMillis: 0 },
        { delayInMillis: 5 },
      ]);

      const tooLong = await update({ delayHours: 1_000_000_000 });
      expect(tooLong.ok ? null : tooLong.error.code).toBe("validation_failed");
      const added = await addSequenceEmail(runtime.db, schoolId, clock, "seq_1", {
        subject: "Later",
        templateId: "system:blank",
        delayHours: 1_000_000_000,
      });
      expect(added.ok ? null : added.error.code).toBe("validation_failed");

      // For a broadcast the same field is the time it goes out.
      state.sequence = { ...state.sequence, type: "broadcast" };
      const broadcast = await update({ delayHours: 24 });
      expect(broadcast.ok ? null : broadcast.error.code).toBe("validation_failed");
      expect(state.patched).toHaveLength(3);
    } finally {
      await runtime.close();
    }
  });

  it("refuses an email order that isn't exactly the sequence's emails (#1388)", async () => {
    const { runtime, clock, schoolId } = await setup();
    const state = {
      sequence: {
        sequenceId: "seq_1",
        type: "sequence",
        emailsOrder: ["e1", "e2"],
        emails: [email(), email({ emailId: "e2" })],
      },
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    const update = (input: Parameters<typeof updateSequence>[4]) =>
      updateSequence(runtime.db, schoolId, clock, "seq_1", input);
    try {
      for (const emailsOrder of [["email_x"], ["e1"], ["e1", "e1"], []]) {
        const refused = await update({ emailsOrder });
        expect(refused.ok ? null : refused.error).toMatchObject({
          code: "validation_failed",
          safeDetails: { reason: expect.stringContaining("exactly once") },
        });
      }
      expect(state.patched).toHaveLength(0);
      expect((await update({ emailsOrder: ["e2", "e1"] })).ok).toBe(true);
      expect((await update({ title: "Renamed" })).ok).toBe(true);
      expect(state.patched).toEqual([{ emailsOrder: ["e2", "e1"] }, { title: "Renamed" }]);
    } finally {
      await runtime.close();
    }
  });

  it("refuses to start a broadcast with an empty subject", async () => {
    const { runtime, clock, schoolId } = await setup();
    const state = {
      sequence: { sequenceId: "seq_1", type: "broadcast", emails: [email({ subject: "" })] },
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    try {
      const result = await startSequence(runtime.db, schoolId, clock, "seq_1");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.safeDetails).toMatchObject({ problem: "subject_empty" });
      expect(state.started).toHaveLength(0);
    } finally {
      await runtime.close();
    }
  });

  it("names the email in a sequence and starts once it is edited", async () => {
    const { runtime, clock, schoolId } = await setup();
    const state = {
      sequence: {
        sequenceId: "seq_1",
        type: "sequence",
        emails: [email(), email({ emailId: "e2", content: placeholder })],
      } as Record<string, unknown>,
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    try {
      const blocked = await startSequence(runtime.db, schoolId, clock, "seq_1");
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(String(blocked.error.safeDetails?.reason)).toStartWith("Email 2:");
        expect(blocked.error.safeDetails).toMatchObject({ emailId: "e2" });
      }
      state.sequence.emails = [email(), email({ emailId: "e2" })];
      const ok = await startSequence(runtime.db, schoolId, clock, "seq_1");
      expect(ok.ok).toBe(true);
      expect(state.started).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("blocks publishing a placeholder into an active sequence only", async () => {
    const { runtime, clock, schoolId } = await setup();
    const state = {
      sequence: {
        sequenceId: "seq_1",
        type: "sequence",
        status: "active",
        emails: [email({ published: false, content: placeholder })],
      } as Record<string, unknown>,
      started: [] as string[],
      patched: [] as unknown[],
    };
    mockService(state);
    try {
      const blocked = await updateSequenceEmail(runtime.db, schoolId, clock, "seq_1", "e1", {
        published: true,
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.error.code).toBe("validation_failed");
      expect(state.patched).toHaveLength(0);

      // Supplying real content in the same request is fine.
      const fixed = await updateSequenceEmail(runtime.db, schoolId, clock, "seq_1", "e1", {
        published: true,
        content: written,
      });
      expect(fixed.ok).toBe(true);

      // Saving a draft is never blocked.
      const draft = await updateSequenceEmail(runtime.db, schoolId, clock, "seq_1", "e1", {
        subject: "",
      });
      expect(draft.ok).toBe(true);

      // A sequence that is not sending yet may hold a published placeholder.
      state.sequence.status = "draft";
      const notLive = await updateSequenceEmail(runtime.db, schoolId, clock, "seq_1", "e1", {
        published: true,
      });
      expect(notLive.ok).toBe(true);

      // Subject cleared while publishing into an active sequence is blocked.
      state.sequence.status = "active";
      state.sequence.emails = [email()];
      const noSubject = await updateSequenceEmail(runtime.db, schoolId, clock, "seq_1", "e1", {
        published: true,
        subject: " ",
      });
      expect(noSubject.ok).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});

describe("emailDelayInMillis", () => {
  it("converts hours to whole milliseconds, up to ten years", () => {
    expect(emailDelayInMillis(0)).toBe(0);
    expect(emailDelayInMillis(1.5)).toBe(5_400_000);
    expect(Number.isInteger(emailDelayInMillis(0.1))).toBe(true);
    expect(emailDelayInMillis(87_600)).toBe(315_360_000_000);
    expect(() => emailDelayInMillis(87_601)).toThrow("at most");
  });
});

describe("isCompleteOrder", () => {
  it("accepts every id once, in any order", () => {
    expect(isCompleteOrder(["b", "a"], ["a", "b"])).toBe(true);
    expect(isCompleteOrder([], [])).toBe(true);
    expect(isCompleteOrder(["a"], ["a", "b"])).toBe(false);
    expect(isCompleteOrder(["a", "a"], ["a", "b"])).toBe(false);
    expect(isCompleteOrder(["a", "c"], ["a", "b"])).toBe(false);
    expect(isCompleteOrder(["a", "b", "b"], ["a", "b"])).toBe(false);
  });
});
