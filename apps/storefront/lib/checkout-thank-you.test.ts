import { describe, expect, it } from "bun:test";
import {
  checkoutSucceeded,
  thankYouAction,
  thankYouMessageKey,
  thankYouResourceName,
  thankYouTitleKey,
} from "./checkout-thank-you";

const course = {
  resourceType: "product" as const,
  productKind: "course" as const,
  productTitle: "Wheel Throwing",
  communityName: null,
};

describe("thankYouAction", () => {
  it("words the button for what was bought", () => {
    expect(thankYouAction(course)).toBe("startLearning");
    expect(thankYouAction({ ...course, productKind: "download" })).toBe("openDownload");
    expect(
      thankYouAction({
        ...course,
        resourceType: "community",
        productKind: null,
        productTitle: null,
        communityName: "Potters",
      }),
    ).toBe("goToCommunity");
  });

  it("treats a product of unknown kind as a course", () => {
    expect(thankYouAction({ ...course, productKind: null })).toBe("startLearning");
  });
});

describe("thankYouResourceName", () => {
  it("prefers the loaded title, then the session's name", () => {
    expect(thankYouResourceName(course, "Wheel Throwing 2")).toBe("Wheel Throwing 2");
    expect(thankYouResourceName(course)).toBe("Wheel Throwing");
    expect(thankYouResourceName(course, "  ")).toBe("Wheel Throwing");
  });

  it("uses the community name for communities", () => {
    expect(
      thankYouResourceName({
        ...course,
        resourceType: "community",
        productTitle: null,
        communityName: "Potters",
      }),
    ).toBe("Potters");
  });

  it("is null without a name", () => {
    expect(thankYouResourceName({ ...course, productTitle: null })).toBeNull();
  });
});

describe("a started free trial", () => {
  it("counts as a successful checkout", () => {
    expect(checkoutSucceeded("trial_started")).toBe(true);
    expect(checkoutSucceeded("paid")).toBe(true);
    expect(checkoutSucceeded("pending")).toBe(false);
    expect(checkoutSucceeded(null)).toBe(false);
  });

  it("is worded as a trial, not a purchase or a payment still processing", () => {
    expect(thankYouTitleKey("trial_started", false)).toBe("thankYouTrial");
    expect(thankYouMessageKey("trial_started", false)).toBe("trialStarted");
  });

  it("keeps the wording of every other status", () => {
    expect(thankYouTitleKey("paid", false)).toBe("thankYouPurchase");
    expect(thankYouTitleKey("pending", false)).toBe("thankYouOrder");
    expect(thankYouTitleKey("paid", true)).toBe("requestSent");
    expect(thankYouMessageKey("paid", true)).toBe("paidAwaitingApproval");
    expect(thankYouMessageKey("paid", false)).toBe("paid");
    expect(thankYouMessageKey(null, false)).toBe("pending");
    expect(thankYouMessageKey("failed", false)).toBe("failed");
    expect(thankYouMessageKey("cancelled", false)).toBe("cancelled");
    expect(thankYouMessageKey("refunded", false)).toBe("refunded");
    expect(thankYouMessageKey("disputed", false)).toBe("underReview");
  });
});
