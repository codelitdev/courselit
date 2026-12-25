"use client";

import type { CodeSnippet, PublicCookieConsent } from "@courselit/api-contract";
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
  consentConfigCategories,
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
import { useCookieBannerShown } from "./cookie-settings-link";
import { usePageBuilderLabels } from "./frontlit-labels";

const LINKED_KEY = "courselit-consent-linked";

type SchoolCode = {
  snippets: CodeSnippet[];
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
 * Injects the school's code snippets, in order, behind its cookie banner.
 * Each snippet waits for the consent category the school chose for it
 * (tagged markup follows its own `data-category`); with the banner off, or
 * nothing to gate, the code runs at once. The banner lists the categories
 * and services the API derived from the same snippets, the wording its
 * revision recorded. Decisions go to the school's consent log.
 *
 * While the plan keeps the code private (a trial), the public settings carry
 * none and `ownerOnly` is set: the code is then fetched through the visitor's
 * own session, and the API returns it only to the school's owner
 * (docs/wip/plan-limits.md, S25). Anonymous visitors never make that call.
 */
export function CodeInjector({
  snippets,
  cookieConsent,
  ownerOnly = false,
}: {
  snippets?: CodeSnippet[] | null;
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
          codeSnippets?: CodeSnippet[];
          cookieConsent?: PublicCookieConsent;
        };
        setOwnerCode({
          snippets: code.codeSnippets ?? [],
          cookieConsent: code.cookieConsent ?? null,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ownerOnly]);

  const code: SchoolCode = ownerCode ?? {
    snippets: snippets ?? [],
    cookieConsent: cookieConsent ?? null,
  };
  const consent = cookieConsentActive(code.cookieConsent) ? code.cookieConsent : null;
  useCookieBannerShown(consent !== null);

  const theme = useSchoolThemeStyle();
  const labels = usePageBuilderLabels();
  const t = useTranslations("layout.cookieConsent");
  const config = useConsentConfig(consent, {
    session: t("sessionCookie"),
    signIn: t("signInCookies"),
    consent: t("consentCookie"),
    sidebar: t("sidebarCookie"),
  });

  const injected = <InjectedCode snippets={code.snippets} />;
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
      categories: consentConfigCategories(consent),
      necessaryCookies: [
        { name: "courselit.learner.session", description: descriptions.session },
        {
          name: "__Host-courselit.login.nonce, courselit.login.nonce, courselit.learner_google_request",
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
