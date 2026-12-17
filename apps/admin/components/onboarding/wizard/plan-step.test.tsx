import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { planPickerCopy } from "@/lib/plan-picker";
import type { BillingCatalog } from "./api";
import { emptyWizardData, type WizardData } from "./flow";
import { PlanStep } from "./steps";

function offer(price: WizardData["price"]): WizardData {
  const data = emptyWizardData();
  return {
    ...data,
    offer: "community",
    price,
    community: { ...data.community, name: "Night Owls" },
  };
}

const unpriced = offer("paid");
const free = offer("free");

const limit = { marketing_emails_month: 25_000, storage_bytes: null, max_upload_bytes: null };

function catalog(trialDays: number): BillingCatalog {
  return {
    catalogRevision: 1,
    currency: "USD",
    checkoutAvailable: true,
    offers: [
      {
        catalogKey: "pro_month",
        plan: "pro",
        interval: "month",
        currency: "USD",
        amountMinor: 2900,
        trialDays,
      },
    ],
    limits: {
      pro: limit,
      business: limit,
      trial: {
        marketing_emails_month: 0,
        storage_bytes: 500 * 1024 ** 2,
        max_upload_bytes: 100 * 1024 ** 2,
      },
    },
  };
}

function render(data: WizardData, billing: BillingCatalog | null = null) {
  return renderToStaticMarkup(
    <PlanStep
      ctx={{ data, patch: () => {}, errors: {} } as never}
      catalog={billing}
      schoolName="Inkwell"
      fullUrl="inkwell.example.com"
      cancelled={false}
      checkoutError={null}
      checkingOut={false}
      onOpenCheckout={() => {}}
      onChangePlan={() => {}}
      mode="form"
      copy={planPickerCopy({ mode: "onboarding", schoolName: "Inkwell" })}
    />,
  );
}

describe("onboarding Plan step", () => {
  test("goes straight to the plans, whatever the first offer is", () => {
    for (const data of [free, unpriced, emptyWizardData()]) {
      const html = render(data);
      expect(html).toContain("Choose a plan");
      expect(html).not.toContain("Your site");
      expect(html).not.toContain("First offer");
      expect(html).not.toContain("draft");
    }
  });

  test("says what the trial allows only when checkout starts one", () => {
    const note =
      "During the trial: 500 MB of storage, files up to 100 MB and no marketing emails. Removing CourseLit branding, your own code and priority support start with your first payment.";
    expect(render(free, catalog(14))).toContain(note);
    expect(render(free, catalog(0))).not.toContain("During the trial");
  });
});
