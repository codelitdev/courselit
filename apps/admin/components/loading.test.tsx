import { describe, expect, mock, test } from "bun:test";
import * as navigation from "next/navigation";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AdminShellContext } from "./layout/admin-shell-context";
import { CourseLitLoading, InlineLoadingScope } from "./loading";

const shell = {
  account: null,
  schools: [],
  registerPageLoading: () => {},
  clearPageLoading: () => {},
};
// No app router is mounted in a static render.
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ push: () => {} }),
}));
const { EventList } = await import("./events/event-list");

function renderInShell(children: ReactNode) {
  return renderToStaticMarkup(
    <AdminShellContext.Provider value={shell}>{children}</AdminShellContext.Provider>,
  );
}

describe("loading states in the admin shell", () => {
  test("a page loader leaves the loading screen to the shell", () => {
    expect(renderInShell(<CourseLitLoading label="Loading page" />)).toBe("");
  });

  test("a loader in an inline scope renders in place", () => {
    const html = renderInShell(
      <InlineLoadingScope>
        <CourseLitLoading label="Loading section" />
      </InlineLoadingScope>,
    );
    expect(html).toContain('aria-label="Loading section"');
  });

  test("the events list loads in place, under its tabs", () => {
    const html = renderInShell(<EventList schoolId="sch_1" canWrite />);
    expect(html).toContain("Upcoming");
    expect(html).toContain('aria-label="Loading events…"');
  });
});
