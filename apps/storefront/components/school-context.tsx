"use client";

import { createContext, type ReactNode, useContext } from "react";

const SchoolContext = createContext<string | null>(null);

/** Provides the school public id (`sch_...`) resolved from the request host
 * to client components, which use it to build path-scoped public API URLs. */
export function SchoolProvider({
  schoolId,
  children,
}: {
  schoolId: string;
  children: ReactNode;
}) {
  return <SchoolContext.Provider value={schoolId}>{children}</SchoolContext.Provider>;
}

export function useSchoolId(): string {
  const schoolId = useContext(SchoolContext);
  if (!schoolId) {
    throw new Error("useSchoolId() must be used inside <SchoolProvider>.");
  }
  return schoolId;
}

/** Browser path of a public API route for a school, e.g.
 * `publicApiPath(schoolId, "/products")` -> `/api/v1/public/sch_x/products`. */
export function publicApiPath(schoolId: string, suffix: string): string {
  return `/api/v1/public/${encodeURIComponent(schoolId)}${suffix}`;
}

export type CheckoutMarketingBox = "ticked" | "unticked" | "hidden";

const CheckoutMarketingBoxContext = createContext<CheckoutMarketingBox>("ticked");

/** How checkout and the free enroll button show the "email me about other
 * courses" box, as the school set it. */
export function CheckoutMarketingBoxProvider({
  value,
  children,
}: {
  value: CheckoutMarketingBox | null | undefined;
  children: ReactNode;
}) {
  return (
    <CheckoutMarketingBoxContext.Provider value={value ?? "ticked"}>
      {children}
    </CheckoutMarketingBoxContext.Provider>
  );
}

export function useCheckoutMarketingBox(): CheckoutMarketingBox {
  return useContext(CheckoutMarketingBoxContext);
}

export type LegalPages = { terms: boolean; privacy: boolean };

const LegalPagesContext = createContext<LegalPages>({ terms: false, privacy: false });

/** Which legal pages the school has published. Checkout and sign-in link to
 * Terms only once the page is published. */
export function LegalPagesProvider({
  value,
  children,
}: {
  value: LegalPages;
  children: ReactNode;
}) {
  return <LegalPagesContext.Provider value={value}>{children}</LegalPagesContext.Provider>;
}

export function useLegalPages(): LegalPages {
  return useContext(LegalPagesContext);
}
