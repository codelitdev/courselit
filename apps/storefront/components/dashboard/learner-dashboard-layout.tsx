"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { useLearnerSession } from "@/components/communities/learner-community";
import { LearnerShell } from "@/components/layout/learner-shell";
import { LearnerAppPrompt } from "@/components/pwa/learner-app-prompt";

export function LearnerDashboardLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isSpacePost = /^\/dashboard\/s\/[^/]+\/[^/]+$/.test(pathname);
  const isDashboardContent =
    !isSpacePost &&
    (pathname === "/dashboard" ||
      pathname.startsWith("/dashboard/s/") ||
      pathname.startsWith("/dashboard/products"));
  if (!isDashboardContent) return <>{children}</>;

  return (
    <LearnerDashboardContent
      isProducts={pathname.startsWith("/dashboard/products")}
      isHome={pathname === "/dashboard"}
      nextPath={pathname}
    >
      {children}
    </LearnerDashboardContent>
  );
}

function LearnerDashboardContent({
  isProducts,
  isHome,
  nextPath,
  children,
}: {
  isProducts: boolean;
  /** Home is the feed, or the learner's products when they have no community. */
  isHome: boolean;
  nextPath: string;
  children: React.ReactNode;
}) {
  const t = useTranslations("dashboard");
  const tLayout = useTranslations("layout");
  const { learner, checking } = useLearnerSession(nextPath);

  return (
    <LearnerShell
      user={learner}
      loading={checking}
      headerTitle={
        isProducts
          ? t("layout.products")
          : isHome
            ? tLayout("navHome")
            : t("layout.feed")
      }
    >
      <main className="grid gap-7">
        {checking ? <CourseLitLoading label={t("layout.loading")} /> : null}
        {!checking && learner && isHome ? <LearnerAppPrompt /> : null}
        {!checking && learner ? children : null}
      </main>
    </LearnerShell>
  );
}
