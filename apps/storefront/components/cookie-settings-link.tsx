"use client";

import type { WidgetInstance } from "@frontlit/page-builder/models";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTranslations } from "use-intl";
import { withCookieSettingsLink } from "@/lib/cookie-consent";

const CookieSettingsLinkContext = createContext(false);
const OwnerBannerContext = createContext<(shown: boolean) => void>(() => {});

/** Set when the school's cookie banner is on, so the footer links to it. */
export function CookieSettingsLinkProvider({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const [ownerBanner, setOwnerBanner] = useState(false);
  return (
    <OwnerBannerContext.Provider value={setOwnerBanner}>
      <CookieSettingsLinkContext.Provider value={active || ownerBanner}>
        {children}
      </CookieSettingsLinkContext.Provider>
    </OwnerBannerContext.Provider>
  );
}

/**
 * During a trial only the school's owner gets the banner, which the public
 * settings don't say: the banner tells the footer that it is showing.
 */
export function useCookieBannerShown(shown: boolean) {
  const setOwnerBanner = useContext(OwnerBannerContext);
  useEffect(() => setOwnerBanner(shown), [setOwnerBanner, shown]);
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
