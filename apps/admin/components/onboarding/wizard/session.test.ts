import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  markManagedCheckout,
  resumeOfferedAt,
  shouldOfferResume,
  takeManagedCheckout,
} from "./session";

describe("offering to resume setup", () => {
  it("offers it on the overview only, never over a page opened on purpose (#1282)", () => {
    expect(resumeOfferedAt("/")).toBe(true);
    expect(resumeOfferedAt("/settings/payment")).toBe(false);
    expect(resumeOfferedAt("/products")).toBe(false);
  });

  it("offers it while setup is under way", () => {
    expect(
      shouldOfferResume({ status: "in_progress", resumePromptHidden: false }),
    ).toBe(true);
  });

  it("never offers it again once the owner said so for the school", () => {
    expect(shouldOfferResume({ status: "in_progress", resumePromptHidden: true })).toBe(
      false,
    );
  });

  it("doesn't offer it when setup is finished or unknown", () => {
    expect(shouldOfferResume({ status: "complete", resumePromptHidden: false })).toBe(
      false,
    );
    expect(shouldOfferResume(null)).toBe(false);
    expect(shouldOfferResume({})).toBe(false);
  });

  it("doesn't offer it for a live school left on the plan step (#1007)", () => {
    const trial = { required: true, entitled: true };
    expect(
      shouldOfferResume(
        { status: "in_progress", step: "plan", billing: trial },
        "active",
      ),
    ).toBe(false);
  });

  it("offers the plan step while the school waits for a plan", () => {
    expect(
      shouldOfferResume(
        {
          status: "in_progress",
          step: "plan",
          billing: { required: true, entitled: false },
        },
        "pending_checkout",
      ),
    ).toBe(true);
    // Unknown billing keeps the old behaviour.
    expect(shouldOfferResume({ status: "in_progress", step: "plan" }, "active")).toBe(
      true,
    );
  });

  it("doesn't offer it once setup reached You're live on a live school", () => {
    expect(shouldOfferResume({ status: "in_progress", step: "live" }, "active")).toBe(
      false,
    );
    // An additional school that ended "isn't live yet" can still pick up.
    expect(
      shouldOfferResume({ status: "in_progress", step: "live" }, "pending_checkout"),
    ).toBe(true);
  });

  it("still offers it mid-setup for a school on its trial", () => {
    expect(
      shouldOfferResume(
        {
          status: "in_progress",
          step: "brand",
          billing: { required: true, entitled: true },
        },
        "active",
      ),
    ).toBe(true);
  });
});

describe("remembering a checkout from the plan-only picker", () => {
  const original = (globalThis as { window?: unknown }).window;
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    };
  });
  afterEach(() => {
    (globalThis as { window?: unknown }).window = original;
  });

  it("recognises the school once, then forgets it", () => {
    markManagedCheckout("sch_1");
    expect(takeManagedCheckout("sch_1")).toBe(true);
    expect(takeManagedCheckout("sch_1")).toBe(false);
  });

  it("doesn't count another school's checkout", () => {
    markManagedCheckout("sch_1");
    expect(takeManagedCheckout("sch_2")).toBe(false);
  });

  it("treats missing storage as no managed checkout", () => {
    (globalThis as { window?: unknown }).window = {};
    expect(takeManagedCheckout("sch_1")).toBe(false);
  });
});
