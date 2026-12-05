import { describe, expect, it } from "bun:test";
import type { CookieConsentSettings } from "@courselit/api-contract";
import {
  acceptedCategoriesLabel,
  bannerCategories,
  categoriesForOption,
  codeCategoryOption,
  cookieBannerPatch,
  draftFromSettings,
  isValidPolicyUrl,
} from "./cookie-consent";

const settings: CookieConsentSettings = {
  enabled: true,
  revision: 3,
  title: "Cookies",
  description: null,
  policyUrl: null,
  defaultPolicyUrl: "/privacy",
  categories: {
    preferences: { description: null, services: null },
    analytics: { description: null, services: "Google Analytics" },
    marketing: { description: null, services: null },
  },
  categoriesInUse: ["analytics"],
};

describe("code category options", () => {
  it("maps the select to category lists and back, whatever the order", () => {
    expect(categoriesForOption("analytics_and_marketing")).toEqual([
      "analytics",
      "marketing",
    ]);
    expect(categoriesForOption("necessary")).toEqual(["necessary"]);
    expect(categoriesForOption("nope")).toBeNull();
    expect(codeCategoryOption(["marketing", "analytics"])).toBe(
      "analytics_and_marketing",
    );
    expect(codeCategoryOption(["preferences"])).toBe("preferences");
    // A combination saved through the API that the select doesn't offer.
    expect(codeCategoryOption(["preferences", "analytics"])).toBeNull();
  });
});

describe("banner categories", () => {
  it("lists what the typed code needs, tagged markup included", () => {
    expect(
      bannerCategories([
        { code: "<script></script>", categories: ["marketing"] },
        { code: " ", categories: ["preferences"] },
        {
          code: '<script type="text/plain" data-category="statistics"></script>',
          categories: ["necessary"],
        },
      ]),
    ).toEqual(["analytics", "marketing"]);
    expect(
      bannerCategories([{ code: "<script></script>", categories: ["necessary"] }]),
    ).toEqual([]);
    expect(
      bannerCategories([{ code: "<style>a{}</style>", categories: ["analytics"] }]),
    ).toEqual([]);
  });
});

describe("the banner form", () => {
  it("sends only what changed, with blank text restoring the default", () => {
    const saved = draftFromSettings(settings);
    expect(cookieBannerPatch(saved, saved)).toBeNull();
    const draft = {
      ...saved,
      enabled: false,
      title: "  ",
      categories: {
        ...saved.categories,
        analytics: { description: "Traffic", services: "Google Analytics" },
      },
    };
    expect(cookieBannerPatch(saved, draft)).toEqual({
      enabled: false,
      title: null,
      categories: { analytics: { description: "Traffic" } },
    });
  });

  it("accepts site paths and http(s) links as the privacy policy", () => {
    expect(isValidPolicyUrl("")).toBe(true);
    expect(isValidPolicyUrl("/privacy")).toBe(true);
    expect(isValidPolicyUrl("https://example.com/privacy")).toBe(true);
    expect(isValidPolicyUrl("//evil.test")).toBe(false);
    expect(isValidPolicyUrl("javascript:alert(1)")).toBe(false);
  });
});

describe("the contact's cookie consent card", () => {
  it("names what was accepted beyond necessary", () => {
    expect(acceptedCategoriesLabel(["necessary"])).toBe("Necessary only");
    expect(acceptedCategoriesLabel(["necessary", "analytics", "marketing"])).toBe(
      "Analytics, Marketing",
    );
  });
});
