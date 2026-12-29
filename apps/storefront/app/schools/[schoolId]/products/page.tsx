import type { Metadata } from "next";
import { PublicSitePage } from "@/components/public-site-page";
import { getStorefrontTranslator } from "@/lib/i18n";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}): Promise<Metadata> {
  const { schoolId } = await params;
  const { t } = await getStorefrontTranslator(schoolId);
  return {
    title: t("catalog.metadata.products"),
  };
}

/** Rendered once per school and address, then served from the cache until the
 * school changes. Nothing here may read the
 * request. */
export const generateStaticParams = () => [];

/**
 * The catalog is a system-owned public surface. It is composed inside the
 * school's homepage header/footer and active theme; it is not a persisted
 * website page.
 */
export default async function PublicProductsPage({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}) {
  const { schoolId } = await params;
  return (
    <PublicSitePage
      pageSlug="products"
      allowEmpty
      systemRoute="products"
      schoolId={schoolId}
    />
  );
}
