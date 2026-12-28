import { describe, expect, test } from "bun:test";
import type { LearnerLocale } from "@courselit/learner-i18n";
import { type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LearnerIntlTestProvider } from "@/components/learner-intl-test-provider";
import { PurchaseCard } from "./learner-purchases";

type Purchase = ComponentProps<typeof PurchaseCard>["purchase"];

const purchase: Purchase = {
  id: "inv_1",
  orderId: "chk_1",
  paymentId: "pay_1",
  resourceType: "community",
  resourceId: "com_1",
  title: "Makers",
  productKind: null,
  productSlug: null,
  items: [],
  planName: "Monthly",
  planKind: "subscription",
  amountMinor: 1000,
  refundedAmountMinor: 0,
  couponCode: null,
  discountAmountMinor: 0,
  currency: "USD",
  status: "paid",
  purchasedAt: "2026-03-05T00:00:00.000Z",
  trialEndsAt: null,
  trialEndedAt: null,
  subscription: { status: "past_due", accessUntil: null },
};

function render(changes: Partial<Purchase> = {}, locale?: LearnerLocale, latest = true) {
  return renderToStaticMarkup(
    <LearnerIntlTestProvider locale={locale}>
      <PurchaseCard
        purchase={{ ...purchase, ...changes }}
        latestOfOrder={latest}
        onCancelled={async () => {}}
      />
    </LearnerIntlTestProvider>,
  );
}

describe("a purchase whose renewal failed", () => {
  test("says so and can be cancelled", () => {
    const html = render();
    expect(html).toContain("Your last payment failed");
    expect(html).toContain("Cancel subscription");
    expect(html).not.toContain("Go to the community");
  });

  test("only on the order's latest payment", () => {
    expect(render({}, undefined, false)).not.toContain("Cancel subscription");
  });

  test("follows the school's language", () => {
    expect(render({}, "de")).toContain("Abo kündigen");
  });

  test("a subscription that renews has no such button", () => {
    const html = render({ subscription: { status: "active", accessUntil: null } });
    expect(html).not.toContain("Cancel subscription");
    expect(html).toContain("Go to the community");
  });
});
