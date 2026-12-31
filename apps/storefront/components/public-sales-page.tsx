import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { PublicCommunityDetail } from "@/components/public-community-detail";
import { PublicProductDetail } from "@/components/public-product-detail";
import { loadPublicPage, PublicSitePage } from "@/components/public-site-page";
import { JsonLd } from "@/components/json-ld";
import {
  getPublicCommunity,
  getPublicProduct,
  getPublicProductDetail,
  getPublicProductPlans,
  getSettings,
} from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";
import { metadataForProductPage, metadataForPublicPage } from "@/lib/public-page-metadata";
import { sitePagePath, sitePageSlugForOldPath } from "@/lib/site-page-path";
import { productJsonLd } from "@/lib/structured-data";

interface Props {
  params: Promise<{ schoolId: string; slug: string }>;
  /** Only for links to a site page's old address, which keep their query. */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export async function salesPageMetadata({ params }: Props): Promise<Metadata> {
  const { schoolId, slug } = await params;
  const settings = await getSettings(schoolId);
  const product = await getPublicProduct(schoolId, slug);
  const community = product ? null : await getPublicCommunity(schoolId, slug);
  const resource = product ?? community;
  if (!resource) {
    const { t } = await getStorefrontTranslator(schoolId);
    return { title: t("layout.notFoundTitle") };
  }

  const { page } = await loadPublicPage(resource.slug, schoolId);
  if (product) return metadataForProductPage(page, product, settings);
  return {
    ...metadataForPublicPage(page, community!.name, settings),
    alternates: { canonical: `/p/${encodeURIComponent(resource.slug)}` },
  };
}

export async function PublicSalesPage({ params, searchParams }: Props) {
  const { schoolId, slug } = await params;
  const product = await getPublicProductDetail(schoolId, slug);
  if (product) {
    const [settings, plans] = await Promise.all([
      getSettings(schoolId),
      getPublicProductPlans(schoolId, product.id),
    ]);
    return (
      <>
        <JsonLd data={productJsonLd(settings, product, plans)} />
        <PublicSitePage
          pageSlug={`p/${product.slug}`}
          salesPageSlug={product.slug}
          allowEmpty
          fallbackToHomepage
          systemRoute="product"
          systemContent={<PublicProductDetail productId={product.id} />}
          salesResource={{ resourceType: "product", resourceId: product.id }}
          schoolId={schoolId}
        />
      </>
    );
  }

  const community = await getPublicCommunity(schoolId, slug);
  if (community) {
    return (
      <PublicSitePage
        pageSlug={`p/${community.slug}`}
        salesPageSlug={community.slug}
        allowEmpty
        fallbackToHomepage
        systemRoute="community"
        systemContent={<PublicCommunityDetail communityId={community.id} />}
        salesResource={{ resourceType: "community", resourceId: community.id }}
        schoolId={schoolId}
      />
    );
  }

  // CourseLit 0.74 served a school's own pages here, so links shared before the
  // school moved still come this way. They now live at `/<slug>`.
  const { page } = await loadPublicPage(sitePageSlugForOldPath(slug), schoolId);
  if (page) permanentRedirect(sitePagePath(page.slug, await searchParams));

  notFound();
}
