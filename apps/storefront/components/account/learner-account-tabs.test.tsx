import { describe, expect, test } from "bun:test";
import type { LearnerLocale } from "@courselit/learner-i18n";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LearnerIntlTestProvider } from "@/components/learner-intl-test-provider";
import { LearnerProducts } from "@/components/dashboard/learner-products";
import { LearnerAccountTabs } from "./learner-account-tabs";

function render(node: ReactNode, locale?: LearnerLocale) {
  return renderToStaticMarkup(
    <LearnerIntlTestProvider locale={locale}>{node}</LearnerIntlTestProvider>,
  );
}

describe("learner account in the school's language", () => {
  test("account tabs read in English by default", () => {
    const html = render(<LearnerAccountTabs />);
    expect(html).toContain('aria-label="Account sections"');
    expect(html).toContain("Profile");
    expect(html).toContain("Notifications");
    expect(html).toContain("Purchases");
  });

  test("account tabs follow the school's language", () => {
    const html = render(<LearnerAccountTabs />, "de");
    expect(html).toContain('aria-label="Kontobereiche"');
    expect(html).toContain("Profil");
    expect(html).toContain("Benachrichtigungen");
    expect(html).toContain("Käufe");
    expect(html).not.toContain("Purchases");
  });

  test("my products page follows the school's language", () => {
    const html = render(<LearnerProducts />, "es");
    expect(html).toContain("Tus productos");
    expect(html).toContain("Continúa aprendiendo donde lo dejaste.");
    expect(html).toContain("Certificados");
    expect(html).not.toContain("Your products");
  });
});
