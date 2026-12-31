"use client";

import { createContext, type ReactNode, useContext } from "react";

export type LegalLinks = { termsUrl?: string; privacyUrl?: string };

const LegalLinksContext = createContext<LegalLinks>({});

export function LegalLinksProvider({
  links,
  children,
}: {
  links: LegalLinks;
  children: ReactNode;
}) {
  return <LegalLinksContext value={links}>{children}</LegalLinksContext>;
}

function LegalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline">
      {children}
    </a>
  );
}

/** Signing in also creates accounts, so this is where a person accepts the
 * terms. Same wording as the hosted OAuth sign-in page, which gets it from
 * `@codelitdev/oauth-server-kit`. Shows nothing without a link. */
export function LegalNotice() {
  const { termsUrl, privacyUrl } = useContext(LegalLinksContext);
  if (!termsUrl && !privacyUrl) return null;
  return (
    <p className="muted text-sm">
      By continuing, you{" "}
      {termsUrl ? (
        <>
          agree to our <LegalLink href={termsUrl}>Terms of Service</LegalLink>
        </>
      ) : null}
      {termsUrl && privacyUrl ? " and " : null}
      {privacyUrl ? (
        <>
          acknowledge our <LegalLink href={privacyUrl}>Privacy Policy</LegalLink>
        </>
      ) : null}
      .
    </p>
  );
}
