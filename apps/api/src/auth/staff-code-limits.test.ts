import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { seedWorld } from "../seed.js";
import { CLIENT_IP_HEADER } from "./api-key-throttle.js";
import { assertStaffCodeAllowed, STAFF_CODE_LIMITS, staffCodeAction } from "./staff-code-limits.js";

async function setup() {
  const clock = freezeRuntimeClock(new Date());
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const [owner] = await runtime.db
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, world.owner.id));
  const now = new Date();
  const ask = (action: "send" | "verify", address: string | null, email = owner!.email, at = now) =>
    assertStaffCodeAllowed(runtime.db, { action, email, address }, at).then(
      () => "ok" as const,
      (error: { status?: string }) => error.status,
    );
  return { runtime, world, email: owner!.email, now, ask };
}

describe("staff sign-in code limits", () => {
  it("limits codes per email address, however many network addresses ask", async () => {
    const t = await setup();
    const { shared, windowMs } = STAFF_CODE_LIMITS.send;
    for (let n = 0; n < shared; n += 1) {
      expect(await t.ask("send", `203.0.113.${n}`)).toBe("ok");
    }
    expect(await t.ask("send", "198.51.100.1")).toBe("TOO_MANY_REQUESTS");
    expect(await t.ask("send", "198.51.100.1", ` ${t.email.toUpperCase()} `)).toBe("TOO_MANY_REQUESTS");
    // Someone else's address, and trying a code, are counted on their own.
    expect(await t.ask("send", "198.51.100.1", "other@example.com")).toBe("ok");
    expect(await t.ask("verify", "198.51.100.1")).toBe("ok");
    expect(
      await t.ask("send", "198.51.100.1", t.email, new Date(t.now.getTime() + windowMs + 1000)),
    ).toBe("ok");
    await t.runtime.close();
  });

  it("keeps room for the account's owner where they are signed in", async () => {
    const t = await setup();
    await t.runtime.db
      .update(schema.session)
      .set({ ipAddress: "192.0.2.7" })
      .where(eq(schema.session.userId, t.world.owner.id));
    for (const action of ["send", "verify"] as const) {
      for (let n = 0; n <= STAFF_CODE_LIMITS[action].shared; n += 1) {
        await t.ask(action, `203.0.113.${n}`);
      }
      expect(await t.ask(action, "203.0.113.200")).toBe("TOO_MANY_REQUESTS");
      expect(await t.ask(action, "192.0.2.7")).toBe("ok");
    }
    await t.runtime.close();
  });

  it("answers with a wait on the sign-in endpoints", async () => {
    const t = await setup();
    const send = (n: number) =>
      t.runtime.auth.auth.handler(
        new Request(`${t.runtime.auth.issuer}/email-otp/send-verification-otp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: t.runtime.auth.publicApiUrl,
            [CLIENT_IP_HEADER]: `203.0.113.${n}`,
          },
          body: JSON.stringify({ email: t.email, type: "sign-in" }),
        }),
      );
    expect((await send(0)).status).toBe(200);
    for (let n = 1; n < STAFF_CODE_LIMITS.send.shared; n += 1) await t.ask("send", null);
    const refused = await send(1);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ code: "TOO_MANY_ATTEMPTS" });
    await t.runtime.close();
  });

  it("covers every endpoint that sends or checks a code", () => {
    expect(staffCodeAction("/email-otp/send-verification-otp")).toBe("send");
    expect(staffCodeAction("/sign-in/email-otp")).toBe("verify");
    expect(staffCodeAction("/get-session")).toBeNull();
  });
});
