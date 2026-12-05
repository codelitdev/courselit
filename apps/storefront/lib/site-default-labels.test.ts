import { describe, expect, it } from "bun:test";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import type { WidgetInstance } from "@frontlit/page-builder/models";
import { translateSiteDefaults } from "./site-default-labels";

const { t } = createLearnerTranslator("de");
const widget = (name: string, settings: Record<string, unknown>) =>
  ({ widgetId: name, name, settings }) as unknown as WidgetInstance;

describe("translateSiteDefaults", () => {
  it("shows the default header in the school's language", () => {
    const header = translateSiteDefaults(
      widget("header", {
        ctaLabel: "Join",
        ctaHref: "/join",
        links: [
          { id: "courselit-header-products", label: "Products", href: "/products" },
          { id: "courselit-header-blog", label: "Blog", href: "/blog" },
          { id: "custom", label: "About", href: "/about" },
        ],
      }),
      t,
    );
    expect(header.settings).toMatchObject({
      ctaLabel: "Beitreten",
      links: [
        { label: "Produkte" },
        { label: "Blog" },
        { label: "About" },
      ],
    });
  });

  it("keeps labels the school edited", () => {
    const header = translateSiteDefaults(
      widget("header", {
        ctaLabel: "Sign up",
        ctaHref: "/join",
        links: [{ id: "courselit-header-products", label: "Shop", href: "/products" }],
      }),
      t,
    );
    expect(header.settings).toMatchObject({ ctaLabel: "Sign up", links: [{ label: "Shop" }] });
  });

  it("translates the default footer and curriculum title", () => {
    const footer = translateSiteDefaults(
      widget("footer", {
        columns: [
          {
            id: "courselit-footer-legal",
            title: "Legal",
            links: [
              { id: "courselit-footer-terms", label: "Terms of use", href: "/terms" },
              { id: "courselit-footer-privacy", label: "Privacy policy", href: "/privacy" },
            ],
          },
        ],
      }),
      t,
    );
    expect(footer.settings).toMatchObject({
      columns: [
        {
          title: "Rechtliches",
          links: [{ label: "Nutzungsbedingungen" }, { label: "Datenschutzerklärung" }],
        },
      ],
    });
    const curriculum = translateSiteDefaults(
      widget("courselit-product-curriculum", { title: "Curriculum" }),
      t,
    );
    expect(curriculum.settings).toMatchObject({ title: "Lehrplan" });
  });
});
