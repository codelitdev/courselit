import { describe, expect, it } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { DEFAULT_SHARED_WIDGETS } from "./website.js";

/**
 * The storefront shows these stored English defaults in the school's language
 * while they are unchanged (apps/storefront/lib/site-default-labels.ts), so
 * they must match the English `layout.siteDefaults` messages.
 */
describe("default header and footer labels", () => {
  it("match the English site-default messages", () => {
    const en = getLearnerMessages("en").layout.siteDefaults;
    const header = DEFAULT_SHARED_WIDGETS.header.settings as {
      ctaLabel: string;
      links: Array<{ label: string }>;
    };
    const footer = DEFAULT_SHARED_WIDGETS.footer.settings as {
      columns: Array<{ title: string; links: Array<{ label: string }> }>;
    };
    expect(header.ctaLabel).toBe(en.join);
    expect(header.links.map((link) => link.label)).toEqual([en.products, en.blog]);
    expect(footer.columns.map((column) => column.title)).toEqual([en.resources, en.legal]);
    expect(footer.columns.flatMap((column) => column.links.map((link) => link.label))).toEqual([
      en.blog,
      en.termsOfUse,
      en.privacyPolicy,
    ]);
  });
});
