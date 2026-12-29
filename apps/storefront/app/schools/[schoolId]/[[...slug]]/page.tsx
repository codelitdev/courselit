import type { Metadata } from "next";
import { PublicCommunityDetail } from "@/components/public-community-detail";
import { PublicProductDetail } from "@/components/public-product-detail";
import {
  loadPublicPage,
  PublicSitePage,
  type PublicSystemRoute,
  publicSystemRouteForSlug,
} from "@/components/public-site-page";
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
import { appleTouchIconPath } from "@/lib/pwa";
import {
  siteLogoUrl as siteLogoUrlFor,
  siteTitle as siteTitleFor,
} from "@/lib/site-branding";
import { homeJsonLd, productJsonLd } from "@/lib/structured-data";

interface Props {
  params: Promise<{ schoolId: string; slug?: string[] }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { schoolId, slug } = await params;
  const pageSlug = (slug ?? []).join("/");
  const settings = await getSettings(schoolId);
  const siteTitle = siteTitleFor(settings);
  const siteLogoUrl = siteLogoUrlFor(settings);

  const systemRoute = publicSystemRouteForSlug(pageSlug);
  const { t } = await getStorefrontTranslator(schoolId);
  if (systemRoute) {
    const routeTitle =
      systemRoute === "blog"
        ? t("layout.blogTitle")
        : systemRoute === "products"
          ? t("layout.productsTitle")
          : t("layout.communitiesTitle");
    return {
      title: { absolute: `${routeTitle} | ${siteTitle}` },
      description: settings?.subtitle?.trim() || undefined,
      ...(settings?.canonicalHost
        ? {
            alternates: {
              canonical: `/${pageSlug
                .split("/")
                .filter(Boolean)
                .map(encodeURIComponent)
                .join("/")}`,
            },
          }
        : {}),
      icons: {
        icon: siteLogoUrl,
        shortcut: siteLogoUrl,
        apple: appleTouchIconPath(settings),
      },
    };
  }

  if (!pageSlug) {
    const { page } = await loadPublicPage("", schoolId);
    return metadataForPublicPage(page, siteTitle, settings, true);
  }

  const product = await getPublicProduct(schoolId, pageSlug);
  if (product) {
    const { page } = await loadPublicPage(product.slug, schoolId);
    return metadataForProductPage(page, product, settings);
  }

  const community = await getPublicCommunity(schoolId, pageSlug);
  if (community) {
    const { page } = await loadPublicPage(community.slug, schoolId);
    return {
      ...metadataForPublicPage(page, community.name, settings, false),
      alternates: {
        canonical: `/p/${encodeURIComponent(community.slug || community.id)}`,
      },
    };
  }

  const { page } = await loadPublicPage(pageSlug, schoolId);
  if (!page) {
    return {
      title: { absolute: `${t("layout.notFoundTitle")} | ${siteTitle}` },
      icons: {
        icon: siteLogoUrl,
        shortcut: siteLogoUrl,
        apple: appleTouchIconPath(settings),
      },
    };
  }
  return metadataForPublicPage(
    page,
    page.title || page.name || siteTitle,
    settings,
    false,
  );
}

/** Rendered once per school and address, then served from the cache until the
 * school changes. Nothing here may read the
 * request. */
export const generateStaticParams = () => [];

export default async function PublicSiteCatchAllPage({ params }: Props) {
  const { schoolId, slug } = await params;
  const pageSlug = (slug ?? []).join("/");
  const systemRoute: PublicSystemRoute | undefined = publicSystemRouteForSlug(pageSlug);

  if (systemRoute || !pageSlug) {
    const settings = pageSlug ? null : await getSettings(schoolId);
    return (
      <>
        {pageSlug ? null : <JsonLd data={homeJsonLd(settings)} />}
        <PublicSitePage
          pageSlug={pageSlug}
          allowEmpty={!pageSlug}
          systemRoute={systemRoute}
          schoolId={schoolId}
        />
      </>
    );
  }

  const product = await getPublicProductDetail(schoolId, pageSlug);
  if (product) {
    const [settings, plans] = await Promise.all([
      getSettings(schoolId),
      getPublicProductPlans(schoolId, product.id),
    ]);
    return (
      <>
        <JsonLd data={productJsonLd(settings, product, plans)} />
        <PublicSitePage
          pageSlug={pageSlug}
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

  const community = await getPublicCommunity(schoolId, pageSlug);
  if (community) {
    return (
      <PublicSitePage
        pageSlug={pageSlug}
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

  return <PublicSitePage pageSlug={pageSlug} allowEmpty={false} schoolId={schoolId} />;
}
