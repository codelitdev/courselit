import { describe, expect, it } from "bun:test";
import type { CourseLitPlan } from "../shared/types";
import {
  buyOptionCopy,
  buyOptions,
  leadMagnetConsentNotice,
  leadMagnetConsentWording,
  pitchPoints,
  showsPlanName,
} from "./plan-copy";

const plan = (overrides: Partial<CourseLitPlan>): CourseLitPlan => ({
  id: "pln_1",
  name: "Plan",
  type: "free",
  currency: "USD",
  amountMinor: 0,
  ...overrides,
});

describe("product buy options", () => {
  it("lists product plans before community plans", () => {
    const { options } = buyOptions([plan({ id: "a" })], [plan({ id: "c" })]);
    expect(options.map((o) => `${o.source}:${o.plan.id}`)).toEqual([
      "product:a",
      "community:c",
    ]);
  });

  it("selects the default product plan first, else the first option", () => {
    const products = [plan({ id: "a" }), plan({ id: "b", isDefault: true })];
    expect(buyOptions(products, []).initial?.plan.id).toBe("b");
    expect(buyOptions([plan({ id: "a" })], []).initial?.plan.id).toBe("a");
    expect(buyOptions([], [plan({ id: "c", isDefault: true })]).initial?.plan.id).toBe(
      "c",
    );
    expect(buyOptions([], []).initial).toBeUndefined();
  });
});

describe("product plan wording", () => {
  const copy = (
    p: CourseLitPlan,
    source: "product" | "community" = "product",
    leadMagnet = false,
  ) => buyOptionCopy({ plan: p, source }, { leadMagnet });

  it("uses main's button captions", () => {
    expect(copy(plan({})).cta).toBe("Get for free");
    expect(copy(plan({ type: "onetime", amountMinor: 1000 })).cta).toBe("Buy now");
    expect(copy(plan({ type: "onetime", amountMinor: 1000 }), "community").cta).toBe(
      "Join community",
    );
  });

  it("says when a community plan includes every product", () => {
    expect(copy(plan({}), "community").detail).toBe("Comes with the community");
    expect(copy(plan({ includesAllProducts: true }), "community").detail).toBe(
      "Comes with the community and every product",
    );
    expect(
      copy(
        plan({ includesAllProducts: true, description: "Our best plan" }),
        "community",
      ).detail,
    ).toBe("Our best plan");
  });

  it("spells out what each paid plan charges", () => {
    expect(copy(plan({ type: "onetime", amountMinor: 1000 }))).toMatchObject({
      price: "$10",
      unit: "",
      finePrint: "One payment of $10 · Secure checkout",
    });
    expect(
      copy(plan({ type: "subscription", amountMinor: 400, billingInterval: "month" })),
    ).toMatchObject({
      price: "$4",
      unit: "/ month",
      finePrint: "$4 a month until you cancel · Secure checkout",
    });
    expect(
      copy(plan({ type: "emi", amountMinor: 2550, installmentCount: 3 })),
    ).toMatchObject({
      price: "$25.50",
      unit: "× 3",
      finePrint: "3 monthly payments of $25.50 · Secure checkout",
    });
  });

  it("offers a subscription plan's free trial", () => {
    const monthly = plan({
      type: "subscription",
      amountMinor: 2500,
      billingInterval: "month",
      trialDays: 7,
    });
    expect(copy(monthly)).toMatchObject({
      price: "$25",
      unit: "/ month",
      cta: "Start free trial",
      finePrint: "Free for 7 days, then $25 a month · Secure checkout",
    });
    expect(
      copy({ ...monthly, billingInterval: "year", trialDays: 1 }).finePrint,
    ).toBe("Free for 1 day, then $25 a year · Secure checkout");
    expect(copy(monthly, "community").finePrint).toBe(
      "Free for 7 days, then $25 a month · Secure checkout",
    );
    expect(copy({ ...monthly, trialDays: null })).toMatchObject({
      cta: "Buy now",
      finePrint: "$25 a month until you cancel · Secure checkout",
    });
    // Only subscriptions have trials, whatever a stray field says.
    expect(
      copy(plan({ type: "onetime", amountMinor: 1000, trialDays: 7 })).finePrint,
    ).toBe("One payment of $10 · Secure checkout");
  });

  it("prefers the plan's own description", () => {
    expect(copy(plan({ description: "Everything, forever" })).detail).toBe(
      "Everything, forever",
    );
    expect(copy(plan({})).detail).toBe("Full access, no card needed");
    expect(copy(plan({}), "product", true).detail).toBe("We email it to you");
  });
});

describe("lead magnet consent", () => {
  const free = plan({});

  it("tells the visitor that claiming it subscribes them, naming the school", () => {
    const copy = buyOptionCopy(
      { plan: free, source: "product" },
      { leadMagnet: true, schoolName: "  Acme Academy " },
    );
    expect(copy.finePrint).toBe(
      "We'll email it to you, along with occasional updates from Acme Academy. Unsubscribe any time.",
    );
  });

  it("still says so when the school has no name", () => {
    expect(leadMagnetConsentNotice("  ")).toBe(
      "We'll email it to you, along with occasional updates from us. Unsubscribe any time.",
    );
    expect(leadMagnetConsentNotice(null)).toBe(leadMagnetConsentNotice(undefined));
  });

  it("keeps the plain free-plan small print when it isn't a lead magnet", () => {
    expect(
      buyOptionCopy(
        { plan: free, source: "product" },
        { leadMagnet: false, schoolName: "Acme" },
      ).finePrint,
    ).toBe("No card needed");
  });

  it("stores the offer title with the notice the visitor saw", () => {
    const notice = leadMagnetConsentNotice("Acme");
    expect(leadMagnetConsentWording(" Free checklist ", notice)).toBe(
      `Free checklist — ${notice}`,
    );
    expect(leadMagnetConsentWording("", notice)).toBe(notice);
  });
});

describe("showsPlanName", () => {
  it("hides a plan name that repeats the price", () => {
    expect(showsPlanName("Free", "Free")).toBe(false);
    expect(showsPlanName(" free ", "Free")).toBe(false);
  });

  it("shows a plan name that says something else", () => {
    expect(showsPlanName("Starter", "Free")).toBe(true);
    expect(showsPlanName("Lifetime", "$49")).toBe(true);
  });

  it("hides an empty plan name", () => {
    expect(showsPlanName("  ", "$49")).toBe(false);
  });
});

describe("pitchPoints", () => {
  const course = { leadMagnet: false, isDownload: false, dripped: false };

  it("promises instant access unless a section unlocks later", () => {
    expect(pitchPoints(course)).toEqual(["instantAccess", "learnAtYourOwnPace"]);
    expect(pitchPoints({ ...course, dripped: true })).toEqual(["learnAtYourOwnPace"]);
  });

  it("describes downloads and email-gated downloads", () => {
    expect(pitchPoints({ ...course, isDownload: true })).toEqual([
      "instantAccess",
      "yoursToKeep",
    ]);
    expect(pitchPoints({ ...course, leadMagnet: true, isDownload: true })).toEqual([
      "free",
      "sentToYourInbox",
    ]);
  });
});
