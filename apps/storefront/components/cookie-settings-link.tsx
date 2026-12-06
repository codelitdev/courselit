"use client";

import type { WidgetInstance } from "@frontlit/page-builder/models";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useTranslations } from "use-intl";
import { withCookieSettingsLink } from "@/lib/cookie-consent";

const CookieSettingsLinkContext = createContext(false);

/** Set when the school's cookie banner is on, so the footer links to it. */
export function CookieSettingsLinkProvider({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return (
    <CookieSettingsLinkContext.Provider value={active}>
      {children}
    </CookieSettingsLinkContext.Provider>
  );
}

/** The layout with a "Cookie settings" footer link while the banner is on. */
export function useLayoutWithCookieSettings(
  layout: WidgetInstance[],
): WidgetInstance[] {
  const active = useContext(CookieSettingsLinkContext);
  const t = useTranslations("layout");
  const cookieSettings = t("cookieConsent.cookieSettings");
  const legal = t("siteDefaults.legal");
  return useMemo(
    () => (active ? withCookieSettingsLink(layout, { cookieSettings, legal }) : layout),
    [active, layout, cookieSettings, legal],
  );
}
