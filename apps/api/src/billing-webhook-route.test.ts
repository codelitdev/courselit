import { describe, expect, it } from "bun:test";
import { composeBilling } from "./billing.js";
import { createExpressApp } from "./express-app.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { billingEnv, LEMONSQUEEZY } from "./test-billing-env.js";

describe("platform billing webhook route", () => {
  it("routes every connected provider and nothing else", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    // Dodo takes new checkout; Lemon Squeezy still has subscribers.
    const billing = await composeBilling(runtime.db, clock, {
      mode: "cloud",
      env: billingEnv("dodo", LEMONSQUEEZY),
    });
    expect(billing.providers).toEqual(["dodo", "lemonsqueezy"]);
    const app = createExpressApp({ ...runtime, billing });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("listen_failed");
    const base = `http://127.0.0.1:${address.port}/webhooks/billing`;
    const post = (provider: string) =>
      fetch(`${base}/${provider}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature": "not-a-signature",
        },
        body: JSON.stringify({
          meta: { event_name: "subscription_created" },
          data: {},
        }),
      });
    try {
      for (const provider of ["stripe", "fake"]) {
        expect((await post(provider)).status).toBe(404);
      }
      // Each connected route reaches the billing engine, which refuses an unsigned body.
      for (const provider of ["dodo", "lemonsqueezy"]) {
        const response = await post(provider);
        expect(response.status).not.toBe(404);
        expect(response.status).toBeGreaterThanOrEqual(400);
      }
    } finally {
      server.close();
      await runtime.close();
    }
  });

  it("limits refused requests per sender, so one can't hold up the others", async () => {
    const previous = process.env.BILLING_WEBHOOK_RATE_LIMIT_PER_MINUTE;
    process.env.BILLING_WEBHOOK_RATE_LIMIT_PER_MINUTE = "3";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const billing = await composeBilling(runtime.db, clock, {
      mode: "cloud",
      env: billingEnv("dodo", LEMONSQUEEZY),
    });
    const app = createExpressApp({ ...runtime, billing });
    if (previous === undefined)
      delete process.env.BILLING_WEBHOOK_RATE_LIMIT_PER_MINUTE;
    else process.env.BILLING_WEBHOOK_RATE_LIMIT_PER_MINUTE = previous;
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("listen_failed");
    const post = async (sender: string, provider = "lemonsqueezy") =>
      (
        await fetch(`http://127.0.0.1:${address.port}/webhooks/billing/${provider}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-signature": "not-a-signature",
            "x-forwarded-for": sender,
          },
          body: JSON.stringify({
            meta: { event_name: "subscription_created" },
            data: {},
          }),
        })
      ).status;
    try {
      // Unknown providers aren't counted.
      for (let n = 0; n < 5; n += 1)
        expect(await post("192.0.2.10", "stripe")).toBe(404);
      for (let n = 0; n < 3; n += 1) expect(await post("192.0.2.10")).toBe(400);
      expect(await post("192.0.2.10")).toBe(429);
      expect(await post("192.0.2.20")).toBe(400);
    } finally {
      server.close();
      await runtime.close();
    }
  });
});
