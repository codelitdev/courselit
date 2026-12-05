"use client";

import type { CookieCategory, PublicCookieConsent } from "@courselit/api-contract";
import {
  type ConsentConfig,
  type ConsentCookie,
  ConsentProvider,
  InjectedCode,
} from "@frontlit/page-builder/consent";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import {
  CONSENT_COOKIE,
  consentCookieName,
  cookieConsentActive,
  decisionAction,
} from "@/lib/cookie-consent";
import {
  linkCookieConsentDecisions,
  recordCookieConsentDecision,
} from "@/lib/cookie-consent-log";
import { readSignedInHint } from "@/lib/header-account";
import { learnerHeaders } from "@/lib/school";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";
import { usePageBuilderLabels } from "./frontlit-labels";

const DEFAULT_CATEGORIES: CookieCategory[] = ["analytics", "marketing"];
const LINKED_KEY = "courselit-consent-linked";

type SchoolCode = {
  head: string;
  body: string;
  headCategories: CookieCategory[];
  bodyCategories: CookieCategory[];
  cookieConsent: PublicCookieConsent | null;
};

/** Attaches the signed-in learner to this visitor's earlier decisions, once a session. */
function linkOnce(consentId: string) {
  if (!readSignedInHint()) return;
  try {
    if (window.sessionStorage.getItem(LINKED_KEY) === consentId) return;
    window.sessionStorage.setItem(LINKED_KEY, consentId);
  } catch {
    // Session storage may be restricted; linking again is harmless.
  }
  void linkCookieConsentDecisions(consentId);
}

/**
 * Injects the school's code, behind its cookie banner. Each field waits for
 * the consent categories the school chose for it (tagged markup follows its
 * own `data-category`); with the banner off, or nothing to gate, the code
 * runs at once as before. Decisions go to the school's consent log.
 *
 * While the plan keeps the code private (a trial), the public settings carry
 * none and `ownerOnly` is set: the code is then fetched through the visitor's
 * own session, and the API returns it only to the school's owner
 * (docs/wip/plan-limits.md, S25). Anonymous visitors never make that call.
 */
export function CodeInjector({
  head,
  body,
  headCategories,
  bodyCategories,
  cookieConsent,
  ownerOnly = false,
}: {
  head?: string | null;
  body?: string | null;
  headCategories?: CookieCategory[] | null;
  bodyCategories?: CookieCategory[] | null;
  cookieConsent?: PublicCookieConsent | null;
  ownerOnly?: boolean;
}) {
  const [ownerCode, setOwnerCode] = useState<SchoolCode | null>(null);

  useEffect(() => {
    if (!ownerOnly || !readSignedInHint()) return;
    let active = true;
    void fetch("/api/v1/learner/site/code-injection", {
      cache: "no-store",
      credentials: "include",
      headers: learnerHeaders(),
    })
      .then(async (response) => {
        if (!active || !response.ok) return;
        const code = (await response.json()) as {
          codeInjectionHead?: string;
          codeInjectionBody?: string;
          codeInjectionHeadCategories?: CookieCategory[];
          codeInjectionBodyCategories?: CookieCategory[];
          cookieConsent?: PublicCookieConsent;
        };
        setOwnerCode({
          head: code.codeInjectionHead ?? "",
          body: code.codeInjectionBody ?? "",
          headCategories: code.codeInjectionHeadCategories ?? DEFAULT_CATEGORIES,
          bodyCategories: code.codeInjectionBodyCategories ?? DEFAULT_CATEGORIES,
          cookieConsent: code.cookieConsent ?? null,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ownerOnly]);

  const code: SchoolCode = ownerCode ?? {
    head: head ?? "",
    body: body ?? "",
    headCategories: headCategories ?? DEFAULT_CATEGORIES,
    bodyCategories: bodyCategories ?? DEFAULT_CATEGORIES,
    cookieConsent: cookieConsent ?? null,
  };
  const consent = cookieConsentActive(code.cookieConsent) ? code.cookieConsent : null;

  const theme = useSchoolThemeStyle();
  const labels = usePageBuilderLabels();
  const t = useTranslations("layout.cookieConsent");
  const config = useConsentConfig(consent, {
    session: t("sessionCookie"),
    signIn: t("signInCookies"),
    consent: t("consentCookie"),
    sidebar: t("sidebarCookie"),
  });

  const injected = (
    <>
      <InjectedCode head={code.head} category={code.headCategories} />
      <InjectedCode body={code.body} category={code.bodyCategories} />
    </>
  );
  if (!config) return injected;
  return (
    <ConsentProvider config={config} theme={theme} labels={labels}>
      {injected}
    </ConsentProvider>
  );
}

function useConsentConfig(
  consent: PublicCookieConsent | null,
  descriptions: { session: string; signIn: string; consent: string; sidebar: string },
): ConsentConfig | null {
  // The callbacks read the latest categories without rebuilding the config.
  const inUse = useRef(consent?.categories.map((category) => category.id) ?? []);
  inUse.current = consent?.categories.map((category) => category.id) ?? [];
  // Read on the client, where the consent store is created and the cookie set.
  const secure = typeof window === "undefined" || window.location.protocol === "https:";

  return useMemo(() => {
    if (!consent) return null;
    const record = (cookie: ConsentCookie) =>
      void recordCookieConsentDecision({
        consentId: cookie.consentId,
        revision: cookie.revision,
        categories: cookie.categories,
        action: decisionAction(cookie.categories, inUse.current),
      });
    return {
      revision: consent.revision,
      categories: consent.categories.map((category) => ({
        id: category.id,
        description: category.description ?? undefined,
        services: category.services ?? undefined,
      })),
      necessaryCookies: [
        { name: "courselit.learner.session", description: descriptions.session },
        {
          name: "courselit.login.nonce, courselit.learner_google_request",
          description: descriptions.signIn,
        },
        { name: CONSENT_COOKIE, description: descriptions.consent },
        { name: "sidebar_state", description: descriptions.sidebar },
      ],
      cookie: { name: consentCookieName(secure) },
      policyUrl: consent.policyUrl ?? undefined,
      text: {
        title: consent.title ?? undefined,
        description: consent.description ?? undefined,
      },
      onFirstConsent: record,
      onChange: record,
      onConsent: (cookie) => linkOnce(cookie.consentId),
    } satisfies ConsentConfig;
  }, [
    consent,
    secure,
    descriptions.session,
    descriptions.signIn,
    descriptions.consent,
    descriptions.sidebar,
  ]);
}
