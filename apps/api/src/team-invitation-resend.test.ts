import { afterEach, describe, expect, it } from "bun:test";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

const saved = {
  fetch: globalThis.fetch,
  server: process.env.SENDLIT_SERVER,
  key: process.env.SENDLIT_PLATFORM_TEAM_API_KEY,
  staffKey: process.env.SENDLIT_STAFF_TEAM_API_KEY,
};
afterEach(() => {
  globalThis.fetch = saved.fetch;
  for (const [name, value] of [
    ["SENDLIT_SERVER", saved.server],
    ["SENDLIT_PLATFORM_TEAM_API_KEY", saved.key],
    ["SENDLIT_STAFF_TEAM_API_KEY", saved.staffKey],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("resending a team invitation (#1086)", () => {
  it("emails the new link, which replaces the old one", async () => {
    process.env.SENDLIT_SERVER = "http://sendlit.test";
    process.env.SENDLIT_PLATFORM_TEAM_API_KEY = "sl_platform_test";
    delete process.env.SENDLIT_STAFF_TEAM_API_KEY;
    const sent: { to?: string; html?: string }[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body) sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: "mail_1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const created = await dispatch(runtime, {
        method: "POST",
        path: "/v1/school/team/invitations",
        headers,
        body: { email: "new.member@example.com", permissions: ["products:read"] },
      });
      expect(created.status).toBe(201);
      const invitation = created.body as { id: string; token: string };
      await Bun.sleep(10);
      const before = sent.length;

      const resent = await dispatch(runtime, {
        method: "POST",
        path: `/v1/school/team/invitations/${invitation.id}/resend`,
        headers,
      });
      expect(resent.status).toBe(200);
      const body = resent.body as { token: string; email: string };
      expect(body.email).toBe("new.member@example.com");
      expect(body.token).not.toBe(invitation.token);
      await Bun.sleep(10);
      const emails = sent
        .slice(before)
        .filter((mail) => mail.to === "new.member@example.com");
      expect(emails).toHaveLength(1);
      expect(emails[0]!.html).toContain(encodeURIComponent(body.token));
    } finally {
      await runtime.close();
    }
  });
});
