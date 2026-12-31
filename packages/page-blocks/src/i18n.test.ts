import { describe, expect, it } from "bun:test";
import { getLearnerMessages, type LearnerLocale } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl";
import { buyOptionCopy } from "./blocks/banner/plan-copy";
import { planCopy } from "./blocks/community/plan-copy";
import { homeCtaLabel } from "./blocks/home-hero/cta";
import type { CourseLitHomeOffer, CourseLitPlan } from "./blocks/shared/types";
import { offerKindLabel, offerPriceLabel, planPrice } from "./blocks/shared/utils";
import type { BlocksText } from "./i18n";

function textFor(locale: LearnerLocale): BlocksText {
  return {
    locale,
    t: createTranslator({
      locale,
      messages: getLearnerMessages(locale),
      namespace: "blocks",
    }),
  };
}

const plan = (overrides: Partial<CourseLitPlan>): CourseLitPlan => ({
  id: "pln_1",
  name: "Plan",
  type: "free",
  currency: "EUR",
  amountMinor: 0,
  ...overrides,
});

const offer = (overrides: Partial<CourseLitHomeOffer>) =>
  ({
    id: "off_1",
    kind: "course",
    title: "Offer",
    slug: "offer",
    description: "",
    priceMinor: 0,
    currency: "EUR",
    featuredImage: null,
    ...overrides,
  }) as CourseLitHomeOffer;

describe("block wording in the school's language", () => {
  it("words product plans in Spanish, prices in Spanish number format", () => {
    const es = textFor("es");
    const monthly = buyOptionCopy(
      {
        plan: plan({
          type: "subscription",
          amountMinor: 1250,
          billingInterval: "month",
        }),
        source: "product",
      },
      { leadMagnet: false },
      es,
    );
    expect(monthly.cta).toBe("Comprar ahora");
    expect(monthly.unit).toBe("/ mes");
    expect(monthly.price).toContain("12,50");
    expect(monthly.finePrint).toContain("al mes hasta que canceles");
    expect(
      buyOptionCopy({ plan: plan({}), source: "product" }, { leadMagnet: true }, es)
        .cta,
    ).toBe("Obtener gratis");
    expect(
      buyOptionCopy(
        { plan: plan({}), source: "product" },
        { leadMagnet: true, schoolName: "Acme" },
        es,
      ).finePrint,
    ).toBe(
      "Te lo enviaremos por correo, junto con novedades ocasionales de Acme. Puedes darte de baja cuando quieras.",
    );
  });

  it("words community plans in German with plural forms", () => {
    const de = textFor("de");
    const emi = planCopy(
      plan({ type: "emi", amountMinor: 3000, installmentCount: 3 }),
      false,
      de,
    );
    expect(emi.unit).toBe("× 3 Zahlungen");
    expect(emi.note).toBe("3 Monatsraten, dann gehört es dir.");
    expect(planCopy(plan({}), true, de).join).toBe("Beitritt anfragen");
    const yearly = planCopy(
      plan({ type: "subscription", amountMinor: 9900, billingInterval: "year" }),
      false,
      de,
    );
    expect(yearly.join).toContain("pro Jahr beitreten");
    expect(yearly.note).toBe("Jährliche Abrechnung. Jederzeit kündbar.");
  });

  it("labels homepage offers in French", () => {
    const fr = textFor("fr");
    expect(offerKindLabel(offer({ kind: "download" }), fr)).toBe(
      "Téléchargement numérique",
    );
    expect(offerPriceLabel(offer({}), fr)).toBe("Gratuit");
    expect(
      offerPriceLabel(offer({ priceMinor: 2000, currency: "EUR", onSale: false }), fr),
    ).toBe("Pas encore en vente");
    expect(homeCtaLabel(offer({ kind: "community" }), fr)).toBe(
      "Rejoindre la communauté",
    );
  });

  it("says how a homepage offer is billed", () => {
    const priced = (overrides: Parameters<typeof offer>[0]) =>
      offer({ priceMinor: 700, currency: "USD", ...overrides });
    expect(
      offerPriceLabel(priced({ planType: "subscription", billingInterval: "month" })),
    ).toBe("$7.00 / month");
    expect(
      offerPriceLabel(
        priced({ planType: "subscription", billingInterval: "year" }),
        textFor("fr"),
      ),
    ).toEndWith("/ an");
    expect(offerPriceLabel(priced({ planType: "emi", installmentCount: 3 }))).toBe(
      "$7.00 × 3",
    );
    expect(offerPriceLabel(priced({ planType: "onetime" }))).toBe("$7.00");
  });

  it("keeps English for callers without a language (Markdown for agents)", () => {
    expect(offerKindLabel(offer({ kind: "course" }))).toBe("Course");
    expect(offerPriceLabel(offer({ priceMinor: 2000, currency: "USD" }))).toBe(
      "$20.00",
    );
    expect(homeCtaLabel(offer({ kind: "download" }))).toBe("Get the download");
    // No plan can be bought (e.g. paid only, no payment provider): no price.
    expect(offerPriceLabel(offer({ priceMinor: 2000, onSale: false }))).toBe(
      "Not on sale yet",
    );
    expect(
      offerPriceLabel(offer({ priceMinor: 2000, currency: "USD", onSale: true })),
    ).toBe("$20.00");
    expect(
      planPrice(
        plan({
          type: "subscription",
          amountMinor: 500,
          currency: "USD",
          billingInterval: "month",
        }),
      ),
    ).toBe("$5.00 / month");
  });
});
