import { describe, expect, it } from "bun:test";
import type { CookieCategory, CookieConsentSettings } from "@courselit/api-contract";
import {
  acceptedCategoriesLabel,
  bannerCategories,
  bannerServices,
  cookieBannerPatch,
  defaultBannerText,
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

describe("banner categories and services", () => {
  const snippet = (name: string, code: string, category: CookieCategory) => ({
    name,
    code,
    category,
  });

  it("lists what the snippets need, tagged markup included", () => {
    expect(
      bannerCategories([
        snippet("Pixel", "<script></script>", "marketing"),
        snippet("Blank", " ", "preferences"),
        snippet(
          "Tagged",
          '<script type="text/plain" data-category="statistics"></script>',
          "necessary",
        ),
      ]),
    ).toEqual(["analytics", "marketing"]);
    expect(
      bannerCategories([snippet("Stripe", "<script></script>", "necessary")]),
    ).toEqual([]);
    expect(
      bannerCategories([snippet("Style", "<style>a{}</style>", "analytics")]),
    ).toEqual([]);
  });

  it("names each category's services after the snippets", () => {
    expect(
      bannerServices([
        snippet("Google Analytics", "<script></script>", "analytics"),
        snippet("PostHog", "<script></script>", "analytics"),
        snippet("Meta Pixel", "<script></script>", "marketing"),
        snippet("Stripe", "<script></script>", "necessary"),
      ]),
    ).toEqual({ analytics: "Google Analytics, PostHog", marketing: "Meta Pixel" });
  });
});

describe("the banner form", () => {
  it("shows the default text in the site's language as placeholders", () => {
    expect(defaultBannerText("es").title).toBe("Usamos cookies");
    expect(defaultBannerText("de").categories.analytics).not.toBe(
      defaultBannerText("en").categories.analytics,
    );
    expect(defaultBannerText(undefined)).toEqual(defaultBannerText("en"));
    expect(defaultBannerText("en").title).toBe("We use cookies");
  });

  it("sends only what changed, with blank text restoring the default", () => {
    const saved = draftFromSettings(settings);
    expect(cookieBannerPatch(saved, saved)).toBeNull();
    const draft = {
      ...saved,
      enabled: false,
      title: "  ",
      categories: {
        ...saved.categories,
        analytics: { description: "Traffic" },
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
