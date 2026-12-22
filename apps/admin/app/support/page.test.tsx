import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SupportChatContext } from "@/components/support-chat";
import SupportPage from "./page";

function render(enabled: boolean, starting = false) {
  return renderToStaticMarkup(
    <SupportChatContext.Provider
      value={{ enabled, starting, contactSupport: async () => {} }}
    >
      <SupportPage />
    </SupportChatContext.Provider>,
  );
}

describe("support page", () => {
  test("offers the chat and the community when CourseLit's team is on chat", () => {
    const html = render(true);
    expect(html).toContain("Documentation");
    expect(html).toContain("Chat with us");
    expect(html).toContain("Start a chat");
    expect(html).toContain("Join the community");
    expect(html).not.toContain("Found a bug?");
    expect(html).not.toContain("Priority support");
  });

  test("keeps the community channels and paid support without the chat", () => {
    const html = render(false);
    expect(html).toContain("Documentation");
    expect(html).toContain("Ask in Discord");
    expect(html).toContain("Found a bug?");
    expect(html).toContain("https://github.com/codelitdev/courselit/issues");
    expect(html).toContain("Priority support");
    expect(html).not.toContain("Chat with us");
  });

  test("shows that the chat is on its way while it opens", () => {
    const html = render(true, true);
    expect(html).toContain("Opening the chat…");
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("Start a chat");
  });
});
