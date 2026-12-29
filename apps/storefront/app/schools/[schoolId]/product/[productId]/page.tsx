import type { Metadata } from "next";
import { PublicProductDetail } from "@/components/public-product-detail";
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
    title: t("catalog.metadata.product"),
  };
}

/** Rendered once per school and address, then served from the cache until the
 * school changes. Nothing here may read the
 * request. */
export const generateStaticParams = () => [];

export default async function PublicProductDetailPage({
  params,
}: {
  params: Promise<{ schoolId: string; productId: string }>;
}) {
  const { schoolId, productId } = await params;
  return (
    <PublicSitePage
      pageSlug=""
      allowEmpty
      systemRoute="product"
      salesResource={{ resourceType: "product", resourceId: productId }}
      systemContent={<PublicProductDetail productId={productId} />}
      schoolId={schoolId}
    />
  );
}
