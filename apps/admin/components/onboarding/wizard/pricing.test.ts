import { describe, expect, it } from "bun:test";
import { paidPlanBody } from "./api";
import {
  courseWaitsForLesson,
  desiredPlan,
  emptyWizardData,
  isHiddenPaidOffer,
  laterItems,
  learnerLink,
  liveStepCopy,
  liveSubtitle,
  offerIsLive,
  offerPriceLabel,
  offerPublishable,
  offerSavedToast,
  parseDraft,
  parsePriceInput,
  planAction,
  serializeDraft,
  validateBuild,
  type WizardData,
} from "./flow";

function course(over: Partial<WizardData> = {}): WizardData {
  const data = emptyWizardData({ currency: "USD" });
  return {
    ...data,
    offer: "course",
    course: { ...data.course, title: "Watercolour basics" },
    ...over,
  };
}

describe("parsePriceInput", () => {
  it("turns a typed price into minor units", () => {
    expect(parsePriceInput("49", "USD")).toEqual({ ok: true, amount: 49, amountMinor: 4900 });
    expect(parsePriceInput(" 9.99 ", "USD")).toEqual({
      ok: true,
      amount: 9.99,
      amountMinor: 999,
    });
    expect(parsePriceInput("1000", "JPY")).toEqual({
      ok: true,
      amount: 1000,
      amountMinor: 1000,
    });
  });

  it("rejects blank, zero, negative and non-numeric prices", () => {
    for (const value of ["", "0", "-5", "abc"]) {
      expect(parsePriceInput(value, "USD")).toEqual({
        ok: false,
        error: "Enter a price greater than zero.",
      });
    }
  });

  it("rejects more decimals than the currency allows", () => {
    expect(parsePriceInput("9.999", "USD")).toEqual({
      ok: false,
      error: "Use at most 2 decimal places for USD.",
    });
    expect(parsePriceInput("10.5", "JPY")).toEqual({
      ok: false,
      error: "JPY prices are whole numbers.",
    });
  });
});

describe("validateBuild price", () => {
  it("asks for a price only for a paid offer with payments connected", () => {
    const paid = course({ price: "paid", amount: "" });
    expect(validateBuild(paid, { paymentsConnected: true }).price).toBe(
      "Enter a price greater than zero.",
    );
    expect(validateBuild(paid, { paymentsConnected: false }).price).toBeUndefined();
    expect(validateBuild(paid).price).toBeUndefined();
    expect(
      validateBuild(course({ price: "free" }), { paymentsConnected: true }).price,
    ).toBeUndefined();
    expect(
      validateBuild(course({ price: "paid", amount: "25" }), { paymentsConnected: true })
        .price,
    ).toBeUndefined();
  });
});

describe("desiredPlan", () => {
  it("is free for a free offer", () => {
    expect(desiredPlan(course(), false)).toEqual({ kind: "free" });
  });

  it("is none for a paid offer without payments or without a valid price", () => {
    expect(desiredPlan(course({ price: "paid", amount: "25" }), false)).toEqual({
      kind: "none",
    });
    expect(desiredPlan(course({ price: "paid", amount: "" }), true)).toEqual({
      kind: "none",
    });
  });

  it("is a paid plan in the school's currency once payments are connected", () => {
    expect(
      desiredPlan(course({ price: "paid", amount: "25", currency: "EUR" }), true),
    ).toEqual({ kind: "paid", amount: 25, amountMinor: 2500, currency: "EUR" });
  });
});

describe("planAction", () => {
  const paid = { kind: "paid", amount: 25, amountMinor: 2500, currency: "USD" } as const;

  it("creates a plan when there is none, unless none is wanted", () => {
    expect(planAction({}, { kind: "free" })).toBe("create");
    expect(planAction({}, paid)).toBe("create");
    expect(planAction({}, { kind: "none" })).toBe("keep");
  });

  it("archives the plan when the offer should stay hidden", () => {
    expect(planAction({ planId: "p1", planKind: "free" }, { kind: "none" })).toBe("archive");
  });

  it("replaces a plan of the other kind; older drafts' plans are free", () => {
    expect(planAction({ planId: "p1" }, paid)).toBe("replace");
    expect(planAction({ planId: "p1", planKind: "free" }, paid)).toBe("replace");
    expect(
      planAction(
        { planId: "p1", planKind: "paid", planAmountMinor: 2500, planCurrency: "USD" },
        { kind: "free" },
      ),
    ).toBe("replace");
  });

  it("updates a paid plan whose price changed and keeps one that did not", () => {
    const refs = {
      planId: "p1",
      planKind: "paid" as const,
      planAmountMinor: 2500,
      planCurrency: "USD",
    };
    expect(planAction(refs, paid)).toBe("keep");
    expect(planAction(refs, { ...paid, amountMinor: 3000, amount: 30 })).toBe("update");
    expect(planAction(refs, { ...paid, currency: "EUR" })).toBe("update");
    expect(planAction({ planId: "p1" }, { kind: "free" })).toBe("keep");
  });
});

describe("offerPublishable", () => {
  it("publishes free offers and paid ones with a paid plan", () => {
    expect(offerPublishable(course())).toBe(true);
    expect(offerPublishable(course({ price: "paid" }))).toBe(false);
    expect(
      offerPublishable(course({ price: "paid", refs: { planId: "p1", planKind: "paid" } })),
    ).toBe(true);
    expect(
      offerPublishable(course({ price: "paid", refs: { planId: "p1", planKind: "free" } })),
    ).toBe(false);
    expect(offerPublishable(course({ offer: null }))).toBe(false);
  });

  it("marks only a paid offer without a price as hidden", () => {
    expect(isHiddenPaidOffer(course({ price: "paid" }))).toBe(true);
    expect(
      isHiddenPaidOffer(course({ price: "paid", refs: { planId: "p1", planKind: "paid" } })),
    ).toBe(false);
    expect(isHiddenPaidOffer(course())).toBe(false);
  });
});

describe("offerPriceLabel", () => {
  it("shows the typed price of a paid offer", () => {
    expect(offerPriceLabel(course({ price: "paid", amount: "49" }))).toContain("49");
    expect(offerPriceLabel(course({ price: "paid", amount: "" }))).toBeNull();
    expect(offerPriceLabel(course({ amount: "49" }))).toBeNull();
  });
});

describe("live copy", () => {
  it("says a priced paid offer is live", () => {
    const priced = course({
      price: "paid",
      refs: { planId: "p1", planKind: "paid", published: true },
    });
    expect(offerIsLive(priced)).toBe(true);
    expect(liveSubtitle(priced)).toBe(
      "Learners can visit your site and enroll in Watercolour basics now.",
    );
    expect(laterItems(priced)).toEqual([]);
  });

  it("says an unpriced paid offer waits on payments", () => {
    const hidden = course({ price: "paid", refs: { published: false } });
    expect(offerIsLive(hidden)).toBe(false);
    expect(liveSubtitle(hidden)).toContain("appears once you connect payments");
    expect(laterItems(hidden)).toEqual([
      "Connect payments and add a price to publish Watercolour basics",
    ]);
  });
});

describe("a course without a live lesson (#1353)", () => {
  it("says the draft waits for a lesson, not a price", () => {
    const waiting = course({ refs: { published: false } });
    expect(courseWaitsForLesson(waiting)).toBe(true);
    expect(liveSubtitle(waiting)).toContain("Add a live lesson to publish it");
    expect(laterItems(waiting)).toEqual([
      "Add a live lesson to publish Watercolour basics",
    ]);
    expect(courseWaitsForLesson(course({ refs: { published: true } }))).toBe(false);
    expect(courseWaitsForLesson(course({ price: "paid", refs: { published: false } }))).toBe(
      false,
    );
  });

  it("doesn't promise to publish a course saved without a lesson", () => {
    const empty = course();
    empty.course = { ...empty.course, lessonKind: "text", lessonBody: " " };
    expect(offerSavedToast(empty)).toContain("once it has a live lesson");
    empty.course = { ...empty.course, lessonBody: "Hello" };
    expect(offerSavedToast(empty)).toEndWith("It goes live with your school");
  });
});

describe("live step copy", () => {
  it("says the school is live when it is online", () => {
    const copy = liveStepCopy(course({ offer: null }), "Inkwell", true);
    expect(copy.title).toBe("Inkwell is live");
    expect(copy.sub).toContain("Your site is up");
  });

  it("never says live while the school waits for a CourseLit plan", () => {
    const copy = liveStepCopy(course({ offer: null }), "Inkwell", false);
    expect(copy.title).toBe("Inkwell isn't live yet");
    expect(`${copy.eyebrow} ${copy.title} ${copy.sub}`).not.toMatch(/is live|is up|You're live/);
    expect(copy.sub).toContain("pick a CourseLit plan");
    expect(laterItems(course({ offer: null }), false)).toEqual([
      "Pick a CourseLit plan to put your site online",
    ]);
  });
});

describe("liveStepCopy while the site is switched on", () => {
  it("says the site is on its way, not live", () => {
    const copy = liveStepCopy(course({ offer: null }), "Inkwell", true, true);
    expect(copy.title).toBe("Inkwell is almost live");
    expect(`${copy.eyebrow} ${copy.title} ${copy.sub}`).not.toMatch(
      /is live|is up|You're live|pick a CourseLit plan/,
    );
  });
});

describe("offerSavedToast", () => {
  it("says a paid offer without a price stays hidden (#1011)", () => {
    const hidden = { ...course({ price: "paid", refs: {} }), offer: "community" as const };
    hidden.community = { ...hidden.community, name: "Makers" };
    expect(offerSavedToast(hidden)).toBe("Makers is saved as a draft. Add a price and publish it from your dashboard");
    expect(offerSavedToast(hidden)).not.toContain("goes live");
  });

  it("says a free or priced offer goes live with the school", () => {
    const free = course();
    free.course = { ...free.course, lessonKind: "text", lessonBody: "Hello" };
    expect(offerSavedToast(free)).toBe(
      "Watercolour basics is saved. It goes live with your school",
    );
    expect(
      offerSavedToast({ ...free, price: "paid", refs: { planId: "p1", planKind: "paid" } }),
    ).toContain("goes live with your school");
  });
});

describe("learnerLink", () => {
  it("opens the site when there is no offer", () => {
    expect(learnerLink(course({ offer: null }))).toEqual({ kind: "site" });
  });

  it("opens the live page once the offer is published", () => {
    expect(
      learnerLink(course({ refs: { productSlug: "wc", published: true } })),
    ).toEqual({ kind: "live", path: "/p/wc" });
    expect(
      learnerLink(
        course({ offer: "community", refs: { communityId: "c1", published: true } }),
      ),
    ).toEqual({ kind: "live", path: "/join" });
  });

  it("previews a course that is not published", () => {
    expect(
      learnerLink(
        course({
          price: "paid",
          refs: { productId: "prd_1", productSlug: "wc", published: false },
        }),
      ),
    ).toEqual({ kind: "preview", productId: "prd_1", slug: "wc" });
  });

  it("has no link for other offers that are not live", () => {
    expect(
      learnerLink(
        course({ offer: "download", price: "paid", refs: { productId: "prd_1" } }),
      ),
    ).toBeNull();
    expect(
      learnerLink(course({ offer: "community", price: "paid", refs: { published: false } })),
    ).toBeNull();
  });

  it("treats a free offer in an older draft as published", () => {
    expect(learnerLink(course({ refs: { productSlug: "wc" } }))).toEqual({
      kind: "live",
      path: "/p/wc",
    });
  });
});

describe("draft round trip", () => {
  it("keeps the price and the plan refs", () => {
    const data = course({
      price: "paid",
      amount: "49",
      refs: {
        productId: "prd_1",
        planId: "p1",
        planKind: "paid",
        planAmountMinor: 4900,
        planCurrency: "USD",
        published: true,
      },
    });
    const restored = parseDraft(JSON.parse(JSON.stringify(serializeDraft(data))));
    expect(restored.amount).toBe("49");
    expect(restored.refs).toMatchObject({
      planId: "p1",
      planKind: "paid",
      planAmountMinor: 4900,
      planCurrency: "USD",
      published: true,
    });
    const weird = parseDraft({ refs: { planKind: "gold", published: "yes" } });
    expect(weird.refs.planKind).toBeUndefined();
    expect(weird.refs.published).toBeUndefined();
  });
});

describe("paidPlanBody", () => {
  it("is a one-time plan named in the school's language", () => {
    expect(paidPlanBody("en", { amount: 49, amountMinor: 4900 })).toEqual({
      name: "One-time payment",
      description: "",
      type: "onetime",
      kind: "one_time",
      oneTimeAmount: 49,
      amountMinor: 4900,
    });
    expect(paidPlanBody("de", { amount: 49, amountMinor: 4900 }).name).not.toBe(
      "One-time payment",
    );
  });
});
