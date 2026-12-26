import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { listContacts } from "./contacts.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import {
  getNewsletterSignupSettings,
  updateNewsletterSignupSettings,
} from "./newsletter-signup.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import { jsonResponse, sendLitContact } from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

type Call = { method: string; url: URL; body: unknown };

async function setup(locale = "en") {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    "test-secret-that-is-at-least-thirty-two-characters";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const created = await createSchool(
    runtime.db,
    {
      name: "Opt-in School",
      subdomain: "opt-in-school",
      locale,
      currency: "USD",
      principalId: world.owner.id,
      requestId: "req-opt-in",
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
      server: "http://sendlit.test",
      remoteTeamId: "team_opt_in",
      encryptedTeamKey: encryptIntegrationSecret("sl_opt_in_key"),
    })
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, school!.id),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    );

  const calls: Call[] = [];
  let answer: (call: Call) => Response = () => jsonResponse({});
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const call: Call = {
      method: init?.method ?? request?.method ?? "GET",
      url: new URL(request?.url ?? String(input)),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;

  return {
    runtime,
    clock,
    world,
    schoolId: school!.id,
    publicSchoolId: created.value.id,
    calls,
    answer: (fn: (call: Call) => Response) => {
      answer = fn;
    },
    config: { server: "http://sendlit.test", provisioningApiKey: null },
    async close() {
      globalThis.fetch = originalFetch;
      await runtime.close();
    },
  };
}

describe("newsletter double opt-in", () => {
  it("is off by default and turning it on creates a double opt-in SendLit form", async () => {
    const t = await setup();
    try {
      expect(await getNewsletterSignupSettings(t.runtime.db, t.schoolId)).toEqual({
        doubleOptIn: false,
      });

      t.answer(() =>
        jsonResponse(
          { formId: "frm_news", name: "Website newsletter", doubleOptIn: true },
          201,
        ),
      );
      const on = await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );
      expect(on).toEqual({ ok: true, value: { doubleOptIn: true } });
      expect(t.calls).toHaveLength(1);
      expect(t.calls[0]).toMatchObject({
        method: "POST",
        body: { name: "Website newsletter", doubleOptIn: true },
      });
      expect(t.calls[0]!.url.pathname).toBe("/forms");

      // Off keeps the form, so turning it on again reuses it.
      const off = await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: false },
        t.config,
      );
      expect(off).toEqual({ ok: true, value: { doubleOptIn: false } });
      expect(t.calls).toHaveLength(1);

      t.answer(() => jsonResponse({ formId: "frm_news", doubleOptIn: true }));
      await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );
      expect(t.calls[1]).toMatchObject({
        method: "PATCH",
        body: { doubleOptIn: true },
      });
      expect(t.calls[1]!.url.pathname).toBe("/forms/frm_news");
    } finally {
      await t.close();
    }
  });

  it("can't be turned on while the school can't send the confirmation email", async () => {
    const t = await setup();
    try {
      t.answer(() =>
        jsonResponse(
          {
            error: "confirmation_sender_unavailable",
            message: "This team has no active sending mailbox.",
          },
          422,
        ),
      );
      const result = await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe("conflict");
      expect(String(result.error.safeDetails?.reason)).toContain(
        "can't send email yet",
      );
      expect(await getNewsletterSignupSettings(t.runtime.db, t.schoolId)).toEqual({
        doubleOptIn: false,
      });
    } finally {
      await t.close();
    }
  });

  it("sends signups through the form instead of subscribing them", async () => {
    const t = await setup();
    try {
      t.answer(() => jsonResponse({ formId: "frm_news", doubleOptIn: true }, 201));
      await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );

      t.answer(() => jsonResponse({ status: "confirmation_sent" }));
      const response = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/public/${t.publicSchoolId}/newsletter/subscribe`,
        headers: {
          "content-type": "application/json",
          "x-courselit-client-ip": "203.0.113.7",
          "user-agent": "FanBrowser/1.0",
        },
        body: {
          email: "Fan@Example.com",
          name: "Fan",
          consentWording: "Get updates from Opt-in School",
        },
      });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        status: "confirmation_sent",
        email: "fan@example.com",
      });
      const submission = t.calls.at(-1)!;
      expect(submission.method).toBe("POST");
      expect(submission.url.pathname).toBe("/forms/frm_news/submissions");
      const body = submission.body as {
        email: string;
        name: string;
        clientIp: string;
        consent: Record<string, string>;
        confirmation: {
          url: string;
          email: { subject: string; html: string; text: string };
        };
      };
      expect(body).toMatchObject({
        email: "fan@example.com",
        name: "Fan",
        clientIp: "203.0.113.7",
      });
      // What the visitor agreed to goes with the signup; the mailing service
      // records it, with their IP, once they confirm.
      expect(body.consent).toEqual({
        source: "newsletter_signup",
        wording: "Get updates from Opt-in School",
        userAgent: "FanBrowser/1.0",
      });
      // The school writes the email and the link opens its own site.
      expect(body.confirmation.url).toMatch(
        /^https?:\/\/opt-in-school\.[^/]+\/newsletter\/confirm\/\{\{token\}\}$/,
      );
      expect(body.confirmation.email.subject).toBe(
        "Confirm your subscription to Opt-in School",
      );
      expect(body.confirmation.email.html).toContain('href="{{confirmUrl}}"');
      expect(body.confirmation.email.html).toContain("Opt-in School");
      expect(body.confirmation.email.text).toContain(
        "Yes, subscribe me: {{confirmUrl}}",
      );
      expect(JSON.stringify(body)).not.toMatch(/sendlit/i);

      // The account exists, but nothing that would subscribe it is queued.
      const [account] = await t.runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, t.schoolId),
            eq(schema.schoolAccounts.email, "fan@example.com"),
          ),
        );
      expect(account).toBeDefined();
      expect(account!.sendlitContactId).toBeNull();
      const jobs = await t.runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(
          and(
            eq(schema.integrationOutboxJobs.schoolId, t.schoolId),
            eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
          ),
        );
      expect(jobs).toHaveLength(0);

      // Once confirmed, SendLit has the contact; the contact list links it.
      t.answer(() =>
        jsonResponse({
          items: [sendLitContact({ contactId: "c_fan", email: "fan@example.com" })],
          total: 1,
        }),
      );
      const listed = await listContacts(
        t.runtime.db,
        {
          schoolId: t.schoolId,
          publicSchoolId: t.publicSchoolId,
          principalId: t.world.owner.id,
          requestId: "req-list",
          permissions: new Set<never>(),
        },
        { page: 1, rowsPerPage: 50 },
        t.clock,
        { config: t.config },
      );
      if (!listed.ok) throw new Error("Listing contacts failed");
      expect(listed.value.items.map((item) => item.email)).toEqual(["fan@example.com"]);
      expect(listed.value.items[0]!.marketing.subscribed).toBe(true);
      const [linked] = await t.runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.id, account!.id));
      expect(linked!.sendlitContactId).toBe("c_fan");
    } finally {
      await t.close();
    }
  });

  it("writes the confirmation email and its link in the school's language", async () => {
    const t = await setup("de");
    try {
      t.answer(() => jsonResponse({ formId: "frm_news", doubleOptIn: true }, 201));
      await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );
      t.answer(() => jsonResponse({ status: "confirmation_sent" }));
      const response = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/public/${t.publicSchoolId}/newsletter/subscribe`,
        headers: { "content-type": "application/json" },
        body: { email: "fan@example.com" },
      });
      expect(response.status).toBe(200);
      const body = t.calls.at(-1)!.body as {
        confirmation: { email: { subject: string; html: string; text: string } };
      };
      expect(body.confirmation.email.subject).toBe("Bestätige dein Abo bei Opt-in School");
      expect(body.confirmation.email.html).toContain('<html lang="de">');
      expect(body.confirmation.email.text).toContain("Ja, abonnieren: {{confirmUrl}}");
    } finally {
      await t.close();
    }
  });

  it("confirms the token from the school's own page through its form", async () => {
    const t = await setup();
    try {
      const confirm = (token: string) =>
        dispatch(t.runtime, {
          method: "POST",
          path: `/v1/public/${t.publicSchoolId}/newsletter/confirm`,
          headers: {
            "content-type": "application/json",
            "x-courselit-client-ip": "198.51.100.4",
            "user-agent": "ClickBrowser/2.0",
          },
          body: { token },
        });

      // No form yet: nothing to confirm.
      expect((await confirm("tok_early")).status).toBe(400);
      expect(t.calls).toHaveLength(0);

      t.answer(() => jsonResponse({ formId: "frm_news", doubleOptIn: true }, 201));
      await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );

      t.answer(() => jsonResponse({ status: "confirmed" }));
      const ok = await confirm("tok_good");
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ status: "confirmed" });
      // The consent record takes the IP and browser of whoever confirmed.
      expect(t.calls.at(-1)).toMatchObject({
        method: "POST",
        body: {
          token: "tok_good",
          clientIp: "198.51.100.4",
          userAgent: "ClickBrowser/2.0",
        },
      });
      expect(t.calls.at(-1)!.url.pathname).toBe("/forms/frm_news/confirmations");

      t.answer(() => jsonResponse({ error: "invalid_token" }, 400));
      expect((await confirm("tok_old")).status).toBe(400);

      t.answer(() => jsonResponse({ error: "boom" }, 500));
      expect((await confirm("tok_any")).status).toBe(409);
    } finally {
      await t.close();
    }
  });

  it("turns a signup away when the form can't send confirmations", async () => {
    const t = await setup();
    try {
      t.answer(() => jsonResponse({ formId: "frm_news", doubleOptIn: true }, 201));
      await updateNewsletterSignupSettings(
        t.runtime.db,
        t.schoolId,
        t.clock,
        { doubleOptIn: true },
        t.config,
      );
      t.answer(() =>
        jsonResponse({ error: "form_unavailable", message: "Can't send." }, 503),
      );
      const response = await dispatch(t.runtime, {
        method: "POST",
        path: `/v1/public/${t.publicSchoolId}/newsletter/subscribe`,
        headers: { "content-type": "application/json" },
        body: { email: "late@example.com" },
      });
      expect(response.status).toBe(409);
      const accounts = await t.runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "late@example.com"));
      expect(accounts).toHaveLength(0);
    } finally {
      await t.close();
    }
  });
});
