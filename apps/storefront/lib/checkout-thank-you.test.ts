import { describe, expect, it } from "bun:test";
import { thankYouAction, thankYouResourceName } from "./checkout-thank-you";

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
