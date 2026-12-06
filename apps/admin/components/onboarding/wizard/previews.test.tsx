import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyWizardData, type WizardData } from "./flow";
import { HomePreview, ProductPreview } from "./previews";

function wizard(locale: string, patch: Partial<WizardData> = {}): WizardData {
  return { ...emptyWizardData({ language: locale }), ...patch };
}

describe("onboarding site previews", () => {
  test("the home preview uses the language picked in the wizard", () => {
    const html = renderToStaticMarkup(
      <HomePreview data={wizard("es")} schoolName="" fullUrl="tu-escuela.test" />,
    );
    expect(html).toContain("Tu escuela");
    expect(html).toContain("Suscribirme");
    expect(html).not.toContain("Subscribe");
  });

  test("the product preview translates its labels but keeps the creator's text", () => {
    const data = wizard("de", {
      offer: "course",
      course: { ...emptyWizardData().course, title: "Aquarell für alle" },
    });
    const html = renderToStaticMarkup(
      <ProductPreview data={data} schoolName="Inkwell" fullUrl="inkwell.test" />,
    );
    expect(html).toContain("Aquarell für alle");
    expect(html).toContain("Kostenlos einschreiben");
    expect(html).toContain("Anmelden");
    expect(html).toContain("Inkwell");
  });

  test("English stays the default", () => {
    const html = renderToStaticMarkup(
      <HomePreview data={wizard("en")} schoolName="" fullUrl="your-school.test" />,
    );
    expect(html).toContain("Your school");
    expect(html).toContain("Get updates from Your school");
  });

  test("the tagline is the homepage headline, as on the real site", () => {
    const html = renderToStaticMarkup(
      <HomePreview
        data={wizard("en", {
          brand: { ...emptyWizardData().brand, tagline: "Paint every day" },
        })}
        schoolName="Inkwell"
        fullUrl="inkwell.test"
      />,
    );
    // Once, in the hero: the site footer doesn't show it.
    expect(html.split("Paint every day")).toHaveLength(2);
    expect(html).toMatch(/<h1[^>]*>Paint every day<\/h1>/);
  });
});
