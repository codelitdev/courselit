import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import { loginMethodChanges, sequenceAuditAction } from "./audit-log.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { jsonResponse, sendLitEmail, sendLitSequence } from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const NOW = new Date("2026-03-01T00:00:00.000Z");
const READY_CONTENT = {
  style: {
    colors: {
      background: "#ffffff",
      foreground: "#000000",
      border: "#e5e5e5",
      accent: "#2563eb",
      accentForeground: "#ffffff",
    },
  },
  meta: { previewText: "" },
  content: [{ blockType: "text", settings: { content: "Hello" } }],
};

describe("loginMethodChanges", () => {
  it("lists each method turned on or off", () => {
    expect(loginMethodChanges(["email"], ["email", "google"])).toEqual([
      { action: "login_method.enabled", method: "google" },
    ]);
    expect(loginMethodChanges(["email", "google"], ["google"])).toEqual([
      { action: "login_method.disabled", method: "email" },
    ]);
    expect(loginMethodChanges(["email"], ["email"])).toEqual([]);
  });
});

describe("sequenceAuditAction", () => {
  const broadcast = (delayInMillis: unknown) => ({
    type: "broadcast",
    emails: [{ delayInMillis }],
  });
  it("calls a started broadcast sent, or scheduled when its time is ahead", () => {
    expect(sequenceAuditAction(broadcast(0), "started", NOW)).toBe("broadcast.sent");
    expect(sequenceAuditAction(broadcast(NOW.getTime() - 1), "started", NOW)).toBe(
      "broadcast.sent",
    );
    expect(sequenceAuditAction(broadcast(NOW.getTime() + 60_000), "started", NOW)).toBe(
      "broadcast.scheduled",
    );
    expect(
      sequenceAuditAction(broadcast(String(NOW.getTime() + 60_000)), "started", NOW),
    ).toBe("broadcast.scheduled");
    expect(
      sequenceAuditAction(broadcast("2026-03-02T00:00:00.000Z"), "started", NOW),
    ).toBe("broadcast.scheduled");
    expect(sequenceAuditAction({ type: "broadcast" }, "started", NOW)).toBe(
      "broadcast.sent",
    );
  });
  it("names other changes after the kind of mail", () => {
    expect(sequenceAuditAction(broadcast(0), "created", NOW)).toBe("broadcast.created");
    expect(sequenceAuditAction(broadcast(0), "paused", NOW)).toBe("broadcast.paused");
    expect(sequenceAuditAction({ type: "sequence" }, "started", NOW)).toBe(
      "sequence.started",
    );
  });
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("mail changes in the audit log", () => {
  it("logs the mailing address, signup settings and broadcasts being created, sent, scheduled and paused", async () => {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY =
      "test-secret-that-is-at-least-thirty-two-characters";
    process.env.SENDLIT_SERVER = "http://127.0.0.1:4101";
    process.env.SENDLIT_ORGANIZATION_API_KEY = "sl_mock_admin_key";
    const clock = freezeRuntimeClock(NOW);
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    try {
      const world = await seedWorld(runtime, clock);
      await runtime.db.insert(schema.schoolIntegrations).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        provider: "sendlit",
        server: "http://127.0.0.1:4101",
        externalId: world.schoolA.publicId,
        remoteTeamId: "team_school_a",
        encryptedTeamKey: encryptIntegrationSecret("sl_mock_team_key"),
        status: "ready",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      // When each broadcast goes out, by id.
      const sendAt: Record<string, number> = {
        seq_now: 0,
        seq_later: NOW.getTime() + 60 * 60_000,
      };
      const broadcast = (sequenceId: string, status = "draft") =>
        sendLitSequence({
          sequenceId,
          type: "broadcast",
          status,
          emailsOrder: ["em_1"],
          emails: [
            sendLitEmail({
              content: READY_CONTENT,
              delayInMillis: sendAt[sequenceId] ?? 0,
            }),
          ],
        });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(init.body as string) : undefined;
        if (url.includes("/settings/general")) {
          return jsonResponse({
            postalAddress: body?.postalAddress ?? { line1: "1 Main St", country: "US" },
          });
        }
        const id = url.match(/\/sequences\/([^/]+)/)?.[1];
        if (url.includes("/start")) return jsonResponse(broadcast(id!, "active"));
        if (url.includes("/pause")) return jsonResponse(broadcast(id!, "paused"));
        if (url.endsWith("/sequences") && method === "POST") {
          return jsonResponse(broadcast("seq_now"), 201);
        }
        if (id) return jsonResponse(broadcast(id));
        return jsonResponse({ ok: true });
      }) as typeof fetch;
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const call = (method: string, path: string, body?: unknown) =>
        dispatch(runtime, { method, path, headers, body });

      // Anti-spam rules need the city, so a save without one is refused (#1174).
      expect(
        (
          await call("PATCH", "/v1/school/mails/settings", {
            postalAddress: { line1: "1 Main St", country: "US" },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call("PATCH", "/v1/school/mails/settings", {
            postalAddress: { line1: "1 Main St", city: " ", country: "US" },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call("PATCH", "/v1/school/mails/settings", {
            postalAddress: { line1: "1 Main St", city: "Springfield", country: "US" },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await call("PATCH", "/v1/school/mails/newsletter-signup", {
            doubleOptIn: false,
          })
        ).status,
      ).toBe(200);
      expect(
        (await call("POST", "/v1/school/mails/sequences", { type: "broadcast" })).status,
      ).toBe(201);
      expect((await call("POST", "/v1/school/mails/sequences/seq_now/start")).status).toBe(
        200,
      );
      expect(
        (await call("POST", "/v1/school/mails/sequences/seq_later/start")).status,
      ).toBe(200);
      expect(
        (await call("POST", "/v1/school/mails/sequences/seq_later/pause")).status,
      ).toBe(200);

      const events = await runtime.db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.schoolId, world.schoolA.id));
      const logged = events
        .filter((event) => ["school", "broadcast"].includes(event.resourceType))
        .filter((event) => event.action !== "school.created")
        .map((event) => [event.action, event.resourceId, event.actorId]);
      expect(logged).toEqual(
        expect.arrayContaining([
          ["school.mailing_address.updated", world.schoolA.publicId, world.owner.id],
          ["school.signup_settings.updated", world.schoolA.publicId, world.owner.id],
          ["broadcast.created", "seq_now", world.owner.id],
          ["broadcast.sent", "seq_now", world.owner.id],
          ["broadcast.scheduled", "seq_later", world.owner.id],
          ["broadcast.paused", "seq_later", world.owner.id],
        ]),
      );
    } finally {
      await runtime.close();
    }
  });
});
