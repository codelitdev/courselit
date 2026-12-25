import {
  getLearnerMessages,
  type LearnerNamespace,
  ogLocaleFor,
  pickLearnerNamespaces,
} from "@courselit/learner-i18n";
import localFont from "next/font/local";
import { type ReactNode, Suspense } from "react";
import "../../globals.css";
import { CodeInjector } from "../../../components/code-injector";
import { CookieSettingsLinkProvider } from "../../../components/cookie-settings-link";
import { CourseLitBadgeProvider } from "../../../components/courselit-badge";
import { LearnerIntlProvider } from "../../../components/learner-intl-provider";
import {
  CheckoutMarketingBoxProvider,
  LegalPagesProvider,
  SchoolProvider,
} from "../../../components/school-context";
import { SchoolThemeProvider } from "../../../components/school-theme-provider";
import { LearnerTooltipProvider } from "../../../components/themed-page-builder";
import { cookieConsentActive } from "../../../lib/cookie-consent";
import { getPageBySlug, getSettings } from "../../../lib/courselit-public";
import { getSchoolLocale } from "../../../lib/i18n";
import { appleTouchIconPath, pwaColors, pwaShortName } from "../../../lib/pwa";
import { siteLogoAlt, siteLogoUrl, siteTitle } from "../../../lib/site-branding";
import { THEME_MODE_SCRIPT } from "../../../lib/theme-mode";
import { ServiceWorkerRegistrar } from "../../../components/pwa/service-worker-registrar";

// This is the storefront's root layout, so `<html lang>` is the school's
// language. Bundled (Google Fonts, Latin subset) so builds never fetch fonts
// over the network.
const hankenGrotesk = localFont({
  src: "../../fonts/hanken-grotesk-latin.woff2",
  weight: "100 900",
  variable: "--font-sans",
});
const splineSansMono = localFont({
  src: "../../fonts/spline-sans-mono-latin.woff2",
  weight: "300 700",
  variable: "--font-mono",
});

/** Namespaces client components use; `emails` stays on the server. */
const CLIENT_NAMESPACES = [
  "common",
  "errors",
  "layout",
  "auth",
  "checkout",
  "catalog",
  "dashboard",
  "account",
  "course",
  "community",
  "certificates",
  "blocks",
  "editor",
  "events",
] as const satisfies readonly LearnerNamespace[];

export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}) {
  const { schoolId } = await params;
  const settings = await getSettings(schoolId);
  // The custom domain or the school's subdomain. Without it, Next.js resolves
  // sharing images against its own localhost address.
  const metadataBase = settings?.siteOrigin ? new URL(settings.siteOrigin) : undefined;
  const title = siteTitle(settings);
  const subtitle = settings?.subtitle?.trim();
  const logoUrl = siteLogoUrl(settings);

  return {
    ...(metadataBase ? { metadataBase } : {}),
    title: {
      default: subtitle ? `${title} | ${subtitle}` : title,
      template: `%s | ${title}`,
    },
    description: subtitle || undefined,
    icons: {
      icon: logoUrl,
      shortcut: logoUrl,
      apple: appleTouchIconPath(settings),
    },
    // The school's installable app (lib/pwa.ts).
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      title: pwaShortName(title),
      statusBarStyle: "default",
    },
    // Pages that set their own openGraph add the locale too (metadataForPublicPage).
    openGraph: { locale: ogLocaleFor(settings?.locale) },
  };
}

export async function generateViewport({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}) {
  const { schoolId } = await params;
  const settings = await getSettings(schoolId);
  return { themeColor: pwaColors(settings).background };
}

function StorefrontProviders({
  children,
  title,
  subtitle,
  themeId,
  themeStyle,
  logoUrl,
  logoAlt,
}: {
  children: ReactNode;
  title?: string | null;
  subtitle?: string | null;
  themeId?: string | null;
  themeStyle?: Record<string, unknown> | null;
  logoUrl?: string | null;
  logoAlt?: string | null;
}) {
  return (
    <SchoolThemeProvider
      title={title}
      subtitle={subtitle}
      themeId={themeId}
      themeStyle={themeStyle}
      logoUrl={logoUrl}
      logoAlt={logoAlt}
    >
      <LearnerTooltipProvider>{children}</LearnerTooltipProvider>
    </SchoolThemeProvider>
  );
}

async function ConfiguredStorefront({
  schoolId,
  children,
}: {
  schoolId: string;
  children: ReactNode;
}) {
  const [settings, termsPage, privacyPage] = await Promise.all([
    getSettings(schoolId),
    getPageBySlug(schoolId, "terms"),
    getPageBySlug(schoolId, "privacy"),
  ]);

  return (
    <LegalPagesProvider
      value={{ terms: Boolean(termsPage), privacy: Boolean(privacyPage) }}
    >
      <StorefrontProviders
        title={settings?.title}
        subtitle={settings?.subtitle}
        themeId={settings?.themeId ?? null}
        themeStyle={settings?.theme ?? null}
        logoUrl={siteLogoUrl(settings)}
        logoAlt={siteLogoAlt(settings)}
      >
        <CookieSettingsLinkProvider
          active={cookieConsentActive(settings?.cookieConsent)}
        >
          <CourseLitBadgeProvider
            url={settings?.courseLitBadgeUrl ?? null}
            reportUrl={settings?.reportAbuseUrl ?? null}
          >
            <CheckoutMarketingBoxProvider value={settings?.checkoutMarketingBox}>
              {children}
            </CheckoutMarketingBoxProvider>
          </CourseLitBadgeProvider>
          {/* Inside the theme, so the cookie banner wears the school's theme. */}
          <CodeInjector
            snippets={settings?.codeSnippets}
            cookieConsent={settings?.cookieConsent}
            ownerOnly={settings?.ownerOnlyCodeInjection === true}
          />
        </CookieSettingsLinkProvider>
      </StorefrontProviders>
    </LegalPagesProvider>
  );
}

export default async function SchoolLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ schoolId: string }>;
}) {
  const { schoolId } = await params;
  const locale = await getSchoolLocale(schoolId);
  const messages = pickLearnerNamespaces(getLearnerMessages(locale), CLIENT_NAMESPACES);

  return (
    <html
      lang={locale}
      data-product="courselit"
      className={`${hankenGrotesk.variable} ${splineSansMono.variable} font-sans`}
      // The script below may add the `dark` class before React hydrates.
      suppressHydrationWarning
    >
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant script, with no user input. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_MODE_SCRIPT }} />
      </head>
      <body className="antialiased">
        <SchoolProvider schoolId={schoolId}>
          <LearnerIntlProvider locale={locale} messages={messages}>
            <Suspense fallback={<StorefrontProviders>{children}</StorefrontProviders>}>
              <ConfiguredStorefront schoolId={schoolId}>
                {children}
              </ConfiguredStorefront>
            </Suspense>
          </LearnerIntlProvider>
        </SchoolProvider>
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}
