import { describe, expect, test } from "bun:test";
import { HOME_OFFERS_BLOCK, registerCourseLitBlocks } from "@courselit/page-blocks";
import { getWidget } from "@frontlit/page-builder";
import type { WidgetProps } from "@frontlit/page-builder/models";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveSchoolTheme } from "@/lib/site-theme";
import { CourseLitLoading } from "./course-lit-loader";
import {
  CourseLitBadge,
  CourseLitBadgeProvider,
  CourseLitBadgeStrip,
  ReportSiteLink,
} from "./courselit-badge";
import { LearnerIntlTestProvider } from "./learner-intl-test-provider";
import { ProductCurriculumBlock, ProductPurchaseBlock } from "./product-page-blocks";

registerCourseLitBlocks();
const theme = resolveSchoolTheme(null, null);

describe("storefront chrome in the school's language", () => {
  test("the badge strip and loader speak Spanish", () => {
    const html = renderToStaticMarkup(
      <LearnerIntlTestProvider locale="es">
        <CourseLitBadgeProvider
          url="https://courselit.app"
          reportUrl="https://courselit.app/docs/policies/report-abuse"
        >
          <CourseLitBadge />
          <ReportSiteLink />
          <CourseLitLoading />
        </CourseLitBadgeProvider>
      </LearnerIntlTestProvider>,
    );
    expect(html).toContain("Con la tecnología de <strong>CourseLit</strong>");
    expect(html).toContain("Denunciar este sitio");
    expect(html).toContain('aria-label="Cargando"');
  });

  test("English stays as it was", () => {
    const html = renderToStaticMarkup(
      <LearnerIntlTestProvider>
        <CourseLitBadgeProvider
          url="https://courselit.app"
          reportUrl="https://courselit.app/docs/policies/report-abuse"
        >
          <CourseLitBadge />
          <ReportSiteLink />
        </CourseLitBadgeProvider>
      </LearnerIntlTestProvider>,
    );
    expect(html).toContain("Powered by <strong>CourseLit</strong>");
    expect(html).toContain("Report this site");
  });

  test('a self-hosted server shows no "Report this site"', () => {
    const html = renderToStaticMarkup(
      <LearnerIntlTestProvider>
        <CourseLitBadgeProvider url={null} reportUrl={null}>
          <CourseLitBadgeStrip />
        </CourseLitBadgeProvider>
      </LearnerIntlTestProvider>,
    );
    expect(html).toBe("");
  });

  test("the product page's curriculum and purchase blocks speak French", () => {
    const html = renderToStaticMarkup(
      <LearnerIntlTestProvider locale="fr">
        <ProductCurriculumBlock
          theme={theme.theme}
          product={{
            id: "prd_1",
            kind: "course",
            sections: [{ id: "s1", title: "Intro" }],
            lessons: [
              {
                id: "l1",
                title: "One",
                status: "published",
                sectionId: "s1",
                requiresEnrollment: false,
              },
              { id: "l2", title: "Two", status: "published", sectionId: "s1" },
            ],
          }}
        />
        <ProductPurchaseBlock
          theme={theme.theme}
          plans={[
            {
              id: "p1",
              name: "Plan",
              description: "",
              type: "onetime",
              currency: "EUR",
              amountMinor: 4950,
              billingInterval: null,
              installmentCount: null,
            },
          ]}
          busyPlanId={null}
          onChoosePlan={() => {}}
          selectedPlanId={null}
          onSelectPlan={() => {}}
        />
      </LearnerIntlTestProvider>,
    );
    expect(html).toContain("Contenu");
    expect(html).toContain("2 leçons");
    expect(html).toContain("Aperçu");
    expect(html).toContain("Acheter");
    expect(html).toContain("49,50");
  });
});

describe("page blocks in the school's language", () => {
  test("the homepage offers block speaks German", () => {
    const Widget = getWidget(HOME_OFFERS_BLOCK)?.widget as ComponentType<WidgetProps>;
    const html = renderToStaticMarkup(
      <LearnerIntlTestProvider locale="de">
        <Widget
          settings={{}}
          state={{ theme }}
          pageData={{
            courseLitHome: {
              offers: [
                {
                  id: "o1",
                  slug: "o1",
                  kind: "download",
                  title: "Workbook",
                  description: "",
                  featuredImage: null,
                  priceMinor: null,
                  currency: "EUR",
                },
              ],
            },
          }}
        />
      </LearnerIntlTestProvider>,
    );
    expect(html).toContain("Angebote");
    expect(html).toContain("Kostenlos");
    expect(html).toContain("Digitaler Download");
    // School-written content is never translated.
    expect(html).toContain("Workbook");
  });
});
