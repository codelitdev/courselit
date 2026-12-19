import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyWizardData, type WizardData } from "./flow";
import { HomePreview, ProductPreview, WirePreview } from "./previews";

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

  test("a paid offer saved without a price stays off the home preview, as on the real site", () => {
    const base = emptyWizardData();
    const community = {
      ...base.community,
      name: "WaterColorer community",
      description: "Share your work and learn together.",
    };
    const hidden = renderToStaticMarkup(
      <HomePreview
        data={wizard("en", { offer: "community", price: "paid", community })}
        schoolName="WaterColorer"
        fullUrl="watercolorer.test"
      />,
    );
    expect(hidden).not.toContain("WaterColorer community");
    expect(hidden).not.toContain("Join the community");
    expect(hidden).not.toContain("<h1");
    expect(hidden).toContain("Get updates from WaterColorer");

    const live = renderToStaticMarkup(
      <HomePreview
        data={wizard("en", {
          offer: "community",
          price: "paid",
          community,
          refs: { planId: "plan_1", planKind: "paid", published: true },
        })}
        schoolName="WaterColorer"
        fullUrl="watercolorer.test"
      />,
    );
    expect(live).toContain("WaterColorer community");
    expect(live).toMatch(/<h1[^>]*>WaterColorer<\/h1>/);
  });

  test("the free download for emails asks only for files, not a price", () => {
    const base = emptyWizardData();
    const leadMagnet = renderToStaticMarkup(
      <WirePreview
        data={wizard("en", {
          offer: "download",
          price: "free",
          download: { ...base.download, leadMagnet: true },
        })}
        fullUrl="inkwell.test"
      />,
    );
    expect(leadMagnet).toContain("Next: upload your files.");
    expect(leadMagnet).not.toContain("price");

    const paid = renderToStaticMarkup(
      <WirePreview data={wizard("en", { offer: "download", price: "paid" })} fullUrl="inkwell.test" />,
    );
    expect(paid).toContain("upload your files and set a price");
  });
});
