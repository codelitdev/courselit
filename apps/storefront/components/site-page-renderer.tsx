"use client";

import { registerCourseLitBlocks } from "@courselit/page-blocks";
import type { PageData, WidgetInstance } from "@frontlit/page-builder/models";
import { Section } from "@frontlit/page-builder/primitives";
import type { PageBuilderLinkProps } from "@frontlit/page-builder/renderer";
import { PageRenderer } from "@frontlit/page-builder/renderer";
import { IntentPrefetchLink } from "@/components/intent-prefetch-link";
import {
  SchoolThemeContextProvider,
  useSchoolThemeMode,
  useSchoolThemeStyle,
} from "@/lib/school-theme-context";
import { resolveSchoolTheme } from "@/lib/site-theme";
import { useLayoutWithCookieSettings } from "./cookie-settings-link";
import { CourseLitBadgeStrip } from "./courselit-badge";
import { usePageBuilderLabels } from "./frontlit-labels";
import { salesProductToCheck } from "@/lib/sales-visitor";
import {
  layoutHasAccountEntry,
  useHeaderForVisitor,
  useSalesPageDataForVisitor,
  useSignedInVisitor,
} from "./use-header-account";

registerCourseLitBlocks();

export const LEARNER_THEME_MODE_KEY = "courselit-learner-theme-mode";

/** Header, footer and block links prefetch on intent, not on sight. */
function SiteLink(props: PageBuilderLinkProps) {
  return <IntentPrefetchLink {...props} />;
}

/** Wraps CourseLit-owned route content in the same themed page primitive used
 * by website pages. It intentionally lives under the page renderer's
 * theme provider so dynamic system routes use the active school theme. */
export function SitePageSection({ children }: { children: React.ReactNode }) {
  const theme = useSchoolThemeStyle();
  return <Section theme={theme}>{children}</Section>;
}

export function SitePageRenderer({
  layout,
  themeId,
  themeStyle,
  pageData,
  children,
  dataSlots,
}: {
  layout: WidgetInstance[];
  themeId?: string | null;
  themeStyle?: Record<string, unknown> | null;
  pageData: PageData;
  children?: React.ReactNode;
  dataSlots?: Record<string, React.ReactNode>;
}) {
  const theme = resolveSchoolTheme(themeId ?? null, themeStyle ?? null);
  const { mode, mounted, setMode } = useSchoolThemeMode();
  const nextTheme = mounted ? mode : "light";
  // Only browsers that signed in before check the session (see useSignedInVisitor).
  const signedIn = useSignedInVisitor(
    layoutHasAccountEntry(layout) || salesProductToCheck(pageData) !== null,
  );
  const visitorLayout = useLayoutWithCookieSettings(useHeaderForVisitor(layout, signedIn));
  const visitorPageData = useSalesPageDataForVisitor(pageData, signedIn);
  // FrontLit's own blocks read their built-in text from `state.labels`.
  const labels = usePageBuilderLabels();

  return (
    <SchoolThemeContextProvider theme={theme}>
      <PageRenderer
        layout={visitorLayout}
        theme={theme}
        pageData={visitorPageData}
        dataSlots={dataSlots}
        nextTheme={nextTheme}
        onThemeModeChange={(mode) => {
          if (mode === "light" || mode === "dark") {
            setMode(mode);
            try {
              window.localStorage.setItem(LEARNER_THEME_MODE_KEY, mode);
            } catch {
              // Local storage may be restricted
            }
          }
        }}
        linkComponent={SiteLink}
        labels={labels}
      >
        {children}
      </PageRenderer>
      <CourseLitBadgeStrip />
    </SchoolThemeContextProvider>
  );
}
