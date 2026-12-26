"use client";

import { publicApiPath, useSchoolId } from "@/components/school-context";
import type { MediaRef } from "@courselit/api-contract";
import { Header1, Subheader1, Text2 } from "@frontlit/page-builder/primitives";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { PublicCatalogCard } from "@/components/public-catalog-card";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

export type PublicCatalogProduct = {
  id: string;
  slug?: string;
  kind: "course" | "download";
  title: string;
  description: string;
  featuredImage: MediaRef | null;
  currency: string;
  priceMinor: number | null;
  /** Unset in older API responses; treated as on sale. */
  onSale?: boolean;
  /** How the price is billed; unset in older API responses. */
  planType?: "free" | "onetime" | "emi" | "subscription" | null;
  billingInterval?: "month" | "year" | null;
  installmentCount?: number | null;
};

/**
 * The school's catalog. The server renders it with the products it listed, so
 * they are in the page's HTML; the browser then refreshes the list in the
 * background, since the server's copy can be up to a minute old.
 */
export function PublicProductsCatalog({
  initialProducts,
}: {
  initialProducts?: PublicCatalogProduct[];
}) {
  const theme = useSchoolThemeStyle();
  const schoolId = useSchoolId();
  const t = useTranslations("catalog");
  const [products, setProducts] = useState<PublicCatalogProduct[]>(
    initialProducts ?? [],
  );
  const [loading, setLoading] = useState(initialProducts === undefined);

  useEffect(() => {
    let active = true;
    void fetch(publicApiPath(schoolId, "/products?limit=50"), {
      credentials: "include",
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok || !active) return;
        const body = (await response.json()) as { items?: PublicCatalogProduct[] };
        setProducts(body.items ?? []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  return (
    <div className="flex flex-col gap-10">
      <header className="flex flex-col gap-4">
        <Header1 theme={theme}>{t("products.title")}</Header1>
        <Subheader1 theme={theme} component="span">
          {t("products.subtitle")}
        </Subheader1>
      </header>

      {loading ? (
        <CourseLitLoading label={t("products.loading")} className="min-h-32" />
      ) : products.length === 0 ? (
        <Text2 theme={theme}>{t("products.empty")}</Text2>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {products.map((product) => {
            return (
              <PublicCatalogCard
                key={product.id}
                href={`/p/${encodeURIComponent(product.slug || product.id)}`}
                title={product.title}
                image={product.featuredImage}
                priceMinor={product.priceMinor}
                onSale={product.onSale}
                billing={product}
                currency={product.currency}
                meta={product.kind === "course" ? t("course") : t("digitalDownload")}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
