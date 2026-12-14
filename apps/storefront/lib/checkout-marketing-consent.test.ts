import { describe, expect, it } from "bun:test";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import {
  checkoutMarketingConsentBody,
  marketingConsentLabel,
} from "./checkout-marketing-consent";

describe("marketingConsentLabel", () => {
  const { t } = createLearnerTranslator("en");
  const checkoutT = (key: string, values?: { school: string }) =>
    t(`checkout.${key}`, values);

  it("names the school", () => {
    expect(marketingConsentLabel(checkoutT, "  Acme Academy ")).toBe(
      "Email me about other products from Acme Academy",
    );
  });

  it("still reads well when the school has no name", () => {
    expect(marketingConsentLabel(checkoutT, null)).toBe("Email me about other products");
    expect(marketingConsentLabel(checkoutT, " ")).toBe("Email me about other products");
  });
});

describe("checkoutMarketingConsentBody", () => {
  it("sends the consent and the wording the learner saw when ticked", () => {
    expect(
      checkoutMarketingConsentBody(true, "Email me about other courses from Acme"),
    ).toEqual({
      marketingConsent: true,
      consentWording: "Email me about other courses from Acme",
    });
  });

  it("sends no wording when unticked", () => {
    expect(checkoutMarketingConsentBody(false, "Email me about other courses")).toEqual({
      marketingConsent: false,
    });
  });
});
