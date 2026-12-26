import { describe, expect, it } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { FeedPostCard } from "./learner-feed";

const post = {
  id: "pst_1",
  title: "Hello",
  content: "First post",
  spaceId: "spc_1",
};

describe("FeedPostCard", () => {
  it("links the title to the post, without being a button around its controls", () => {
    const html = renderToString(
      <AppRouterContext.Provider value={{ prefetch: () => undefined } as never}>
        <IntlProvider locale="en" messages={getLearnerMessages("en")} timeZone="UTC">
          <FeedPostCard
            post={post}
            onReact={() => undefined}
            onOpen={() => undefined}
            onReply={() => undefined}
            onPollChange={() => undefined}
          />
        </IntlProvider>
      </AppRouterContext.Provider>,
    );
    expect(html).toMatch(/<h2[^>]*><a[^>]*href="\/dashboard\/s\/spc_1\/pst_1"[^>]*>Hello/);
    expect(html).not.toContain('role="button"');
  });
});
