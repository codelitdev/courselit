"use client";

import type { PageData, WidgetInstance } from "@frontlit/page-builder/models";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import {
  headerHasAccountEntry,
  readSignedInHint,
  SIGNED_IN_CHANGE_EVENT,
  signedInFromEvent,
  signedInHeaderSettings,
  writeSignedInHint,
} from "@/lib/header-account";
import {
  salesProductToCheck,
  withAccessPending,
  withLearnerProduct,
} from "@/lib/sales-visitor";
import { learnerHeaders } from "@/lib/school";

const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Whether this visitor is a signed-in learner, for public pages. Anonymous
 * visitors cost nothing: the session is only checked when this browser has
 * signed in before, and the remembered state is applied before the first
 * paint so nothing flashes. Pass `enabled: false` to skip the check.
 */
export function useSignedInVisitor(enabled = true): boolean {
  const [signedIn, setSignedIn] = useState(false);

  useBeforePaint(() => {
    if (enabled && readSignedInHint()) setSignedIn(true);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !readSignedInHint()) return;
    let active = true;
    void fetch("/api/v1/learner/me", {
      cache: "no-store",
      credentials: "include",
      headers: learnerHeaders(),
    })
      .then((response) => {
        if (!active) return;
        // Only a definite answer changes the state; a network blip keeps it.
        if (response.ok) setSignedIn(true);
        else if (response.status === 401 || response.status === 403) {
          writeSignedInHint(false);
          setSignedIn(false);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [enabled]);

  // Signing in or out on this page (e.g. at checkout) updates the header now.
  useEffect(() => {
    if (!enabled) return;
    const onChange = (event: Event) => {
      const next = signedInFromEvent(event);
      if (next !== null) setSignedIn(next);
    };
    window.addEventListener(SIGNED_IN_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(SIGNED_IN_CHANGE_EVENT, onChange);
  }, [enabled]);

  return signedIn;
}

/** Whether a page's header offers learners a way to sign in. */
export function layoutHasAccountEntry(layout: WidgetInstance[]): boolean {
  return layout.some(
    (instance) =>
      instance.name === "header" &&
      headerHasAccountEntry(instance.settings as Parameters<typeof headerHasAccountEntry>[0]),
  );
}

/**
 * The sales page data for this visitor: a signed-in learner who already owns
 * the product gets "Continue learning" and their own drip dates. Anonymous
 * visitors keep the cached page and make no request.
 */
export function useSalesPageDataForVisitor(pageData: PageData, signedIn: boolean): PageData {
  const productId = salesProductToCheck(pageData);
  const schoolId = typeof pageData.schoolId === "string" ? pageData.schoolId : null;
  const [learnerView, setLearnerView] = useState<{
    productId: string;
    view: Parameters<typeof withLearnerProduct>[1];
  } | null>(null);
  // The product whose access lookup has finished, whatever it said.
  const [checkedProductId, setCheckedProductId] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn || !productId || !schoolId) return;
    let active = true;
    void fetch(
      `/api/v1/public/${encodeURIComponent(schoolId)}/products/${encodeURIComponent(productId)}`,
      { cache: "no-store", credentials: "include", headers: learnerHeaders() },
    )
      .then(async (response) => {
        if (!response.ok) return;
        const view = (await response.json()) as Parameters<typeof withLearnerProduct>[1];
        if (active) setLearnerView({ productId, view });
      })
      .catch(() => {})
      .finally(() => {
        if (active) setCheckedProductId(productId);
      });
    return () => {
      active = false;
    };
  }, [productId, schoolId, signedIn]);

  return useMemo(() => {
    if (!signedIn || !productId) return pageData;
    if (learnerView && learnerView.productId === productId) {
      return withLearnerProduct(pageData, learnerView.view);
    }
    return checkedProductId === productId ? pageData : withAccessPending(pageData);
  }, [checkedProductId, learnerView, pageData, productId, signedIn]);
}

/** The layout with the header switched to "Dashboard" for a signed-in learner. */
export function useHeaderForVisitor(
  layout: WidgetInstance[],
  signedIn: boolean,
): WidgetInstance[] {
  const t = useTranslations("dashboard.header");
  const dashboardLabel = t("dashboard");

  return useMemo(
    () =>
      signedIn
        ? layout.map((instance) =>
            instance.name === "header"
              ? {
                  ...instance,
                  settings: signedInHeaderSettings(
                    (instance.settings ?? {}) as Parameters<typeof signedInHeaderSettings>[0],
                    dashboardLabel,
                  ),
                }
              : instance,
          )
        : layout,
    [dashboardLabel, layout, signedIn],
  );
}
