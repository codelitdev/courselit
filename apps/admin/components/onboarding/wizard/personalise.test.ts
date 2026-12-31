import { describe, expect, it } from "bun:test";
import currencyList from "@/data/currencies.json";
import { emptyCreatorProfile } from "@/lib/creator-profile";
import {
  buildCopy,
  COACHING_NOTE,
  CURRENCIES,
  detectLocaleDefaults,
  emptyWizardData,
  filterCurrencies,
  homeHeadline,
  isLeadMagnetOffer,
  offerChoiceOf,
  parseDraft,
  pickOfferPatch,
  serializeDraft,
  suggestOffer,
  type WizardData,
} from "./flow";

const profile = (over: Partial<ReturnType<typeof emptyCreatorProfile>> = {}) => ({
  ...emptyCreatorProfile(),
  ...over,
});

describe("currencies (#1009)", () => {
  it("offers every currency Settings › Payments offers", () => {
    expect(CURRENCIES).toHaveLength(currencyList.length);
    expect(CURRENCIES.map((item) => item.value).sort()).toEqual(
      currencyList.map((item) => item.isoCode).sort(),
    );
    expect(CURRENCIES.find((item) => item.value === "JPY")?.label).toBe(
      `JPY, ${currencyList.find((item) => item.isoCode === "JPY")!.name}`,
    );
  });

  it("finds a currency by code first, then by name, ignoring case", () => {
    expect(filterCurrencies("usd")[0]?.value).toBe("USD");
    expect(filterCurrencies("  ").length).toBe(CURRENCIES.length);
    const rupees = filterCurrencies("rupee").map((item) => item.value);
    expect(rupees).toContain("INR");
    expect(rupees).toContain("PKR");
    // Codes that start with the text come before names that contain it.
    const eu = filterCurrencies("eu").map((item) => item.value);
    expect(eu[0]).toBe("EUR");
    expect(filterCurrencies("zzzz")).toEqual([]);
  });

  it("prefills more regions now the list is complete", () => {
    expect(detectLocaleDefaults("ja-JP").currency).toBe("JPY");
    expect(detectLocaleDefaults("pt-BR").currency).toBe("BRL");
    expect(detectLocaleDefaults("en-NZ").currency).toBe("NZD");
    expect(detectLocaleDefaults("et-EE").currency).toBe("EUR");
    expect(detectLocaleDefaults("en-XX").currency).toBe("USD");
  });
});

describe("offer suggestion (#1018)", () => {
  it("suggests nothing without answers", () => {
    expect(suggestOffer(profile())).toBeNull();
    expect(suggestOffer(profile({ teach: "Painting", audience: "large" }))).toBeNull();
  });

  it("suggests the one thing they sell", () => {
    expect(suggestOffer(profile({ sell: ["course"] }))).toEqual({
      choice: "course",
      price: null,
      note: null,
    });
    expect(suggestOffer(profile({ sell: ["community"] }))?.choice).toBe("community");
    expect(suggestOffer(profile({ sell: ["download"], audience: "small" }))?.choice).toBe(
      "download",
    );
  });

  it("suggests a free download for emails to someone just starting", () => {
    expect(suggestOffer(profile({ sell: ["download"], audience: "none" }))).toEqual({
      choice: "lead_magnet",
      price: "free",
      note: null,
    });
    expect(
      suggestOffer(profile({ sell: ["course", "download"], audience: "none" }))?.choice,
    ).toBe("lead_magnet");
  });

  it("maps coaching to a paid course with live sessions", () => {
    expect(suggestOffer(profile({ sell: ["coaching"] }))).toEqual({
      choice: "course",
      price: "paid",
      note: COACHING_NOTE,
    });
    expect(COACHING_NOTE).toContain("Live session");
    // Alongside a community, the community leads and the note stays.
    const both = suggestOffer(profile({ sell: ["community", "coaching"] }));
    expect(both).toEqual({ choice: "community", price: null, note: COACHING_NOTE });
  });

  it("picks between several: a community for a big audience, else a course", () => {
    expect(
      suggestOffer(profile({ sell: ["course", "community"], audience: "large" }))?.choice,
    ).toBe("community");
    expect(
      suggestOffer(profile({ sell: ["course", "community"], audience: "small" }))?.choice,
    ).toBe("course");
    expect(suggestOffer(profile({ sell: ["community", "download"] }))?.choice).toBe(
      "community",
    );
  });
});

describe("offer choice (#1013)", () => {
  const base = emptyWizardData();

  it("makes a free download for emails a free download with the setting on", () => {
    const next = { ...base, ...pickOfferPatch(base, "lead_magnet", { schoolName: "Ink" }) };
    expect(next.offer).toBe("download");
    expect(next.price).toBe("free");
    expect(next.download.leadMagnet).toBe(true);
    expect(isLeadMagnetOffer(next)).toBe(true);
    expect(offerChoiceOf(next)).toBe("lead_magnet");
    expect(buildCopy(next.offer, { leadMagnet: true }).title).toBe(
      "Set up your free download",
    );
  });

  it("keeps the product when switching between a download and a lead magnet", () => {
    const saved: WizardData = {
      ...base,
      offer: "download",
      download: { ...base.download, leadMagnet: true },
      refs: { productId: "prd_1", planId: "plan_1" },
    };
    const next = { ...saved, ...pickOfferPatch(saved, "download", { schoolName: "Ink" }) };
    expect(next.refs.productId).toBe("prd_1");
    expect(next.download.leadMagnet).toBe(false);
    expect(offerChoiceOf(next)).toBe("download");
    // Switching to a course starts over.
    const course = pickOfferPatch(saved, "course", { schoolName: "Ink" });
    expect(course.refs).toEqual({ communityId: undefined });
  });

  it("is never a lead magnet when paid", () => {
    expect(
      isLeadMagnetOffer({
        offer: "download",
        price: "paid",
        download: { ...base.download, leadMagnet: true },
      }),
    ).toBe(false);
  });

  it("takes the suggested price on the first pick only", () => {
    const suggestion = suggestOffer(profile({ sell: ["coaching"] }));
    expect(pickOfferPatch(base, "course", { schoolName: "Ink", suggestion }).price).toBe(
      "paid",
    );
    const chosen: WizardData = { ...base, offer: "community", price: "free" };
    expect(
      pickOfferPatch(chosen, "course", { schoolName: "Ink", suggestion }).price,
    ).toBeUndefined();
    expect(
      pickOfferPatch(base, "community", { schoolName: "Ink", suggestion }).price,
    ).toBeUndefined();
  });

  it("gives a new community starter copy", () => {
    expect(pickOfferPatch(base, "community", { schoolName: "Ink" }).community?.name).toBe(
      "Ink community",
    );
  });

  it("writes the starter copy in the school's language", () => {
    const german = pickOfferPatch({ ...base, locale: "de" }, "community", {
      schoolName: "Ink",
    }).community;
    expect(german?.name).toBe("Ink-Community");
    expect(german?.description).toStartWith("Ein Ort");
    expect(german?.welcome).toStartWith("Willkommen");
  });
});

describe("draft: answers and lead magnet", () => {
  it("round-trips the answers and the lead-magnet choice", () => {
    const data: WizardData = {
      ...emptyWizardData(),
      profile: profile({ teach: "Watercolour", sell: ["course", "coaching"], audience: "small" }),
      offer: "download",
      download: { ...emptyWizardData().download, leadMagnet: true },
    };
    const restored = parseDraft(JSON.parse(JSON.stringify(serializeDraft(data))));
    expect(restored.profile).toEqual(data.profile);
    expect(restored.download.leadMagnet).toBe(true);
  });

  it("drops unknown answers", () => {
    const restored = parseDraft({
      profile: { teach: 4, sell: ["course", "nonsense"], audience: "huge" },
    });
    expect(restored.profile).toEqual({ teach: "", sell: ["course"], audience: null });
  });

  it("reads older free downloads as lead magnets, which is how they were saved", () => {
    expect(parseDraft({ offer: "download", price: "free", download: {} }).download.leadMagnet).toBe(
      true,
    );
    expect(parseDraft({ offer: "download", price: "paid", download: {} }).download.leadMagnet).toBe(
      false,
    );
  });
});

describe("homepage headline (#1009)", () => {
  it("matches the storefront's Home hero", () => {
    expect(homeHeadline("  Paint every day ", "Ink", false)).toBe("Paint every day");
    expect(homeHeadline("", "Ink", true)).toBe("Ink");
    expect(homeHeadline("", "Ink", false)).toBe("");
  });
});
