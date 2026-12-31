"use client";

import { useEffect, useState } from "react";
import { AuthGate } from "@/components/auth-gate";
import { CouponManager } from "@/components/coupons/coupon-manager";
import { DocsResources } from "@/components/docs-resources";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";
import { RestrictedPage } from "@/components/permission-message";
import { hasSchoolPermission } from "@/lib/school-permissions";

type School = {
  id: string;
  currency?: string | null;
  storefrontOrigin?: string | null;
  permissions?: readonly string[];
  selected?: boolean;
};

export default function DiscountCodesPage() {
  useSetBreadcrumb([
    { label: "Sales", href: "/sales/discount-codes" },
    { label: "Discount codes" },
  ]);
  const [school, setSchool] = useState<School | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: School[] }) => {
        const selected =
          body.items?.find((item) => item.selected) ?? body.items?.[0] ?? null;
        if (!selected) setError("Unable to load school context.");
        setSchool(selected);
      })
      .catch(() => setError("Unable to load school context."));
  }, []);

  if (school && !hasSchoolPermission(school, "commerce:read")) {
    return <RestrictedPage title="Discount codes" permission="commerce:read" />;
  }

  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader
          title="Discount codes"
          description="Codes learners enter at checkout, or follow a link to apply, for money off your plans."
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : school ? (
          <CouponManager
            schoolId={school.id}
            currency={school.currency ?? "USD"}
            storefrontOrigin={school.storefrontOrigin ?? null}
            canManage={hasSchoolPermission(school, "commerce:manage")}
          />
        ) : (
          <CourseLitLoading label="Loading…" className="py-12" />
        )}
        <DocsResources area="discount-codes" />
      </main>
    </AuthGate>
  );
}
