import type { ReactNode } from "react";
import { LegalLinksProvider } from "@/components/legal-notice";

/** Reads the legal links on the server, at request time, so one image serves
 * courselit.app and self-hosted installs, which have their own or none. */
export default function LoginLayout({ children }: { children: ReactNode }) {
  return (
    <LegalLinksProvider
      links={{
        termsUrl: process.env.TERMS_URL?.trim() || undefined,
        privacyUrl: process.env.PRIVACY_URL?.trim() || undefined,
      }}
    >
      {children}
    </LegalLinksProvider>
  );
}
