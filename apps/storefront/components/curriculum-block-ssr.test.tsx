import { describe, expect, it } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { PRODUCT_CURRICULUM_BLOCK, registerCourseLitBlocks } from "@courselit/page-blocks";
import { getWidget } from "@frontlit/page-builder";
import type { PageData } from "@frontlit/page-builder/models";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { resolveSchoolTheme } from "@/lib/site-theme";

registerCourseLitBlocks();

const product = {
  id: "prd_1",
  slug: "course",
  kind: "course",
  title: "Course",
  description: "",
  leadMagnet: false,
  featuredImage: null,
  plans: [],
  sections: [
    {
      id: "sec_1",
      title: "Week one",
      dripEnabled: true,
      dripType: "relative-date",
      dripDelaySeconds: 7 * 24 * 60 * 60,
    },
  ],
  lessons: [{ id: "lsn_1", title: "First lesson", sectionId: "sec_1", requiresEnrollment: true }],
};

function render(pageData: Record<string, unknown>) {
  const Widget = getWidget(PRODUCT_CURRICULUM_BLOCK)!.widget;
  return renderToString(
    <IntlProvider locale="en" messages={getLearnerMessages("en")} timeZone="UTC">
      <Widget
        settings={{ title: "Curriculum" } as never}
        state={{ theme: resolveSchoolTheme(null, null) } as never}
        pageData={
          {
            pageType: "site",
            courseLitSalesData: { resourceType: "product", product },
            ...pageData,
          } as PageData
        }
      />
    </IntlProvider>,
  );
}

describe("curriculum block on the server", () => {
  it("puts a storefront's curriculum, drip sections included, in the HTML", () => {
    const html = render({ schoolId: "sch_1" });
    expect(html).toContain("Week one");
    expect(html).toContain("Unlocks 7 days after you enroll");
    expect(html).toContain("First lesson");
    expect(html).not.toContain("Loading curriculum");
  });

  it("waits for the admin product read in the page editor", () => {
    const html = render({});
    expect(html).toContain("Loading curriculum");
  });
});
