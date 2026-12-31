import { describe, expect, it } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { BANNER_BLOCK, COMMUNITY_BLOCK, registerCourseLitBlocks } from "@courselit/page-blocks";
import { getWidget } from "@frontlit/page-builder";
import type { PageData } from "@frontlit/page-builder/models";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { resolveSchoolTheme } from "@/lib/site-theme";

registerCourseLitBlocks();

function render(block: string, editing: boolean) {
  const Widget = getWidget(block)!.widget;
  return renderToString(
    <IntlProvider locale="en" messages={getLearnerMessages("en")} timeZone="UTC">
      <Widget
        // A block saved with a product chosen, before that setting was removed.
        settings={{ productId: "prd_1" } as never}
        state={{ theme: resolveSchoolTheme(null, null) } as never}
        pageData={{ pageType: "site", schoolId: "sch_1" } as PageData}
        editing={editing}
      />
    </IntlProvider>,
  );
}

describe("sales page blocks on a page without a product or community", () => {
  for (const block of [BANNER_BLOCK, COMMUNITY_BLOCK]) {
    it(`hides ${block} from visitors but not from the editor`, () => {
      expect(render(block, false)).toBe("");
      expect(render(block, true)).toContain("border-dashed");
    });
  }
});
