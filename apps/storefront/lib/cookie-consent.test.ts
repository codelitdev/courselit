import { describe, expect, test } from "bun:test";
import type { PublicCookieConsent } from "@courselit/api-contract";
import type { WidgetInstance } from "@frontlit/page-builder/models";
import {
  COOKIE_SETTINGS_HREF,
  consentConfigCategories,
  consentCookieName,
  cookieConsentActive,
  decisionAction,
  withCookieSettingsLink,
} from "./cookie-consent";

const consent = (
  overrides: Partial<PublicCookieConsent> = {},
): PublicCookieConsent => ({
  enabled: true,
  revision: 1,
  categories: [{ id: "analytics", description: null, services: null }],
  title: null,
  description: null,
  policyUrl: null,
  ...overrides,
});

const footer = (columns: unknown[]): WidgetInstance =>
  ({
    widgetId: "shared-footer",
    name: "footer",
    settings: { columns },
  }) as WidgetInstance;
const labels = { cookieSettings: "Cookie settings", legal: "Legal" };
const columnsOf = (layout: WidgetInstance[]) =>
  (
    layout[0].settings as {
      columns: Array<{ id: string; links: Array<{ href: string }> }>;
    }
  ).columns;

describe("cookie consent glue", () => {
  test("passes each category's description and derived services to the banner", () => {
    expect(
      consentConfigCategories(
        consent({
          categories: [
            {
              id: "analytics",
              description: null,
              services: "Google Analytics, PostHog",
            },
            { id: "marketing", description: "Ads we run", services: null },
          ],
        }),
      ),
    ).toEqual([
      {
        id: "analytics",
        description: undefined,
        services: "Google Analytics, PostHog",
      },
      { id: "marketing", description: "Ads we run", services: undefined },
    ]);
  });

  test("uses a host-only cookie over HTTPS", () => {
    expect(consentCookieName(true)).toBe("__Host-courselit.consent");
    expect(consentCookieName(false)).toBe("courselit.consent");
  });

  test("is active only when the banner is on and some category is in use", () => {
    expect(cookieConsentActive(consent())).toBe(true);
    expect(cookieConsentActive(consent({ enabled: false }))).toBe(false);
    expect(cookieConsentActive(consent({ categories: [] }))).toBe(false);
    expect(cookieConsentActive(null)).toBe(false);
  });

  test("names a decision by what it accepted out of the categories in use", () => {
    const inUse = ["analytics", "marketing"] as const;
    expect(decisionAction(["necessary", "analytics", "marketing"], inUse)).toBe(
      "accept_all",
    );
    expect(decisionAction(["necessary"], inUse)).toBe("reject_all");
    expect(decisionAction(["necessary", "marketing"], inUse)).toBe("custom");
  });
});

describe("footer cookie settings link", () => {
  test("joins the Legal column", () => {
    const layout = withCookieSettingsLink(
      [
        footer([
          { id: "courselit-footer-resources", title: "Resources", links: [] },
          {
            id: "courselit-footer-legal",
            title: "Legal",
            links: [{ id: "p", label: "Privacy policy", href: "/privacy" }],
          },
        ]),
      ],
      labels,
    );
    const columns = columnsOf(layout);
    expect(columns[0].links).toEqual([]);
    expect(columns[1].links.map((link) => link.href)).toEqual([
      "/privacy",
      COOKIE_SETTINGS_HREF,
    ]);
  });

  test("falls back to the last column, or a new Legal column", () => {
    const lastColumn = columnsOf(
      withCookieSettingsLink(
        [
          footer([
            { id: "a", title: "A", links: [] },
            { id: "b", title: "B", links: [] },
          ]),
        ],
        labels,
      ),
    );
    expect(lastColumn[1].links.map((link) => link.href)).toEqual([
      COOKIE_SETTINGS_HREF,
    ]);

    const newColumn = columnsOf(withCookieSettingsLink([footer([])], labels));
    expect(newColumn).toEqual([
      {
        id: "courselit-footer-legal",
        title: "Legal",
        links: [
          {
            id: "courselit-footer-cookie-settings",
            label: "Cookie settings",
            href: COOKIE_SETTINGS_HREF,
          },
        ],
      } as never,
    ]);
  });

  test("leaves a footer that already links to the settings, and other blocks, alone", () => {
    const own = footer([
      {
        id: "x",
        title: "X",
        links: [{ id: "c", label: "Cookies", href: COOKIE_SETTINGS_HREF }],
      },
    ]);
    const header = { widgetId: "h", name: "header", settings: {} } as WidgetInstance;
    const layout = withCookieSettingsLink([own, header], labels);
    expect(layout[0]).toBe(own);
    expect(layout[1]).toBe(header);
  });
});
