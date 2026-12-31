import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { fromStripeAmount, toStripeAmount } from "./payments.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { amountMinorForPlan, validatePlan } from "./storefront.js";

const row = (amounts: { oneTimeAmount: number | null; amountMinor: number }) => ({
  kind: "one_time" as const,
  emiAmount: null,
  emiTotalInstallments: null,
  subscriptionMonthlyAmount: null,
  subscriptionYearlyAmount: null,
  billingInterval: null,
  installmentCount: null,
  ...amounts,
});

describe("plan amounts per currency", () => {
  it("stores each currency's own minor unit", () => {
    const usd = validatePlan(
      { name: "P", type: "onetime", oneTimeAmount: 10.5 },
      { currency: "USD" },
    );
    const jpy = validatePlan(
      { name: "P", type: "onetime", oneTimeAmount: 1000 },
      { currency: "JPY" },
    );
    const kwd = validatePlan(
      { name: "P", type: "onetime", oneTimeAmount: 10.25 },
      { currency: "KWD" },
    );
    expect(usd.ok && usd.value.amountMinor).toBe(1050);
    expect(jpy.ok && jpy.value.amountMinor).toBe(1000);
    expect(kwd.ok && kwd.value.amountMinor).toBe(10250);
  });

  it("refuses more decimals than the currency can be charged in", () => {
    expect(
      validatePlan(
        { name: "P", type: "onetime", oneTimeAmount: 10.5 },
        { currency: "JPY" },
      ).ok,
    ).toBe(false);
    expect(
      validatePlan(
        { name: "P", type: "onetime", oneTimeAmount: 10.555 },
        { currency: "USD" },
      ).ok,
    ).toBe(false);
    // A third decimal can't be charged, even in a three-decimal currency.
    expect(
      validatePlan(
        { name: "P", type: "onetime", oneTimeAmount: 10.255 },
        { currency: "KWD" },
      ).ok,
    ).toBe(false);
  });

  it("charges the plan's price in the school's currency", () => {
    expect(
      amountMinorForPlan(row({ oneTimeAmount: 1000, amountMinor: 0 }), "JPY"),
    ).toBe(1000);
    expect(
      amountMinorForPlan(row({ oneTimeAmount: 1000, amountMinor: 0 }), "USD"),
    ).toBe(100000);
    expect(
      amountMinorForPlan(row({ oneTimeAmount: null, amountMinor: 1999 }), "USD"),
    ).toBe(1999);
  });
});

describe("Stripe amounts", () => {
  it("sends and reads ISK and UGX in hundredths, as Stripe requires", () => {
    expect(toStripeAmount(500, "ISK")).toBe(50000);
    expect(fromStripeAmount(50000, "isk")).toBe(500);
    expect(toStripeAmount(500, "UGX")).toBe(50000);
  });

  it("passes every other currency's minor unit through unchanged", () => {
    expect(toStripeAmount(1000, "JPY")).toBe(1000);
    expect(toStripeAmount(1050, "USD")).toBe(1050);
    expect(toStripeAmount(10250, "KWD")).toBe(10250);
    expect(fromStripeAmount(1000, "JPY")).toBe(1000);
  });
});

describe("a school's currency", () => {
  it("refuses a code that isn't a currency (#1340)", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const send = (method: string, path: string, body: unknown) =>
        dispatch(runtime, {
          method,
          path,
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
          body,
        });
      const settings = `/v1/schools/${world.schoolA.publicId}`;
      const newSchool = { name: "Coins", subdomain: "coins-school" };
      for (const refused of [
        await send("PATCH", settings, { currency: "ZZZ" }),
        await send("POST", "/v1/schools", { ...newSchool, currency: "ZZZ" }),
      ]) {
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({
          code: "validation_failed",
          details: { reason: "currency_not_supported" },
        });
      }
      expect((await send("PATCH", settings, { currency: "inr" })).status).toBe(200);
      // Other settings don't touch the currency.
      expect((await send("PATCH", settings, { hideFromSearch: true })).status).toBe(200);
      const [school] = await runtime.db
        .select({ currency: schema.schools.currency })
        .from(schema.schools)
        .where(eq(schema.schools.id, world.schoolA.id));
      expect(school!.currency).toBe("INR");
      const created = await send("POST", "/v1/schools", { ...newSchool, currency: "eur" });
      expect(created.status).toBe(201);
    } finally {
      await runtime.close();
    }
  });
});
