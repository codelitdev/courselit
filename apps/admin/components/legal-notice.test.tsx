import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { type LegalLinks, LegalLinksProvider, LegalNotice } from "./legal-notice";

const termsUrl = "https://school.example/terms";
const privacyUrl = "https://school.example/privacy";

function render(links: LegalLinks) {
  return renderToStaticMarkup(
    <LegalLinksProvider links={links}>
      <LegalNotice />
    </LegalLinksProvider>,
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, "");

describe("LegalNotice", () => {
  test("links both pages", () => {
    const html = render({ termsUrl, privacyUrl });
    expect(text(html)).toBe(
      "By continuing, you agree to our Terms of Service and acknowledge our Privacy Policy.",
    );
    expect(html).toContain(`href="${termsUrl}"`);
    expect(html).toContain(`href="${privacyUrl}"`);
  });

  test("names only the page that is set, and shows nothing without one", () => {
    expect(text(render({ termsUrl }))).toBe(
      "By continuing, you agree to our Terms of Service.",
    );
    expect(text(render({ privacyUrl }))).toBe(
      "By continuing, you acknowledge our Privacy Policy.",
    );
    expect(render({})).toBe("");
  });
});
