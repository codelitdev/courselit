import type { ReactNode } from "react";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The page is a client component, so its title is set here.
export const generateMetadata = learnerPageMetadata((t) => t("account.profile.title"));

export default function AccountProfileLayout({ children }: { children: ReactNode }) {
  return children;
}
