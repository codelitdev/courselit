import { ogLocaleFor } from "@courselit/learner-i18n/locales";
import type { Metadata } from "next";
import type {
  PublicArticle,
  PublicPage,
  PublicProductSummary,
  PublicSettings,
} from "./courselit-public";
import { appleTouchIconPath, pwaIconPath, pwaIconVersion } from "./pwa";
import {
  DEFAULT_SITE_LOGO_URL,
  siteLogoUrl as siteLogoUrlFor,
  siteTitle as siteTitleFor,
} from "./site-branding";

function imageUrl(image: { url?: unknown } | null): string | undefined {
  return typeof image?.url === "string" && image.url.trim() ? image.url : undefined;
}

/**
 * The picture link previews fall back to: the school's logo, or a PNG of its
 * icon when the logo is missing or an SVG, which most apps don't preview.
 */
export function fallbackSocialImage(settings?: PublicSettings | null): string {
  const logoUrl = siteLogoUrlFor(settings);
  const isSvg =
    logoUrl === DEFAULT_SITE_LOGO_URL ||
    settings?.logo?.mimeType === "image/svg+xml" ||
    /\.svg(\?|#|$)/i.test(logoUrl);
  return isSvg ? pwaIconPath("512", pwaIconVersion(settings)) : logoUrl;
}

/**
 * The metadata of a product's sales page. An unlisted product is only for
 * people with the link, so search engines never list it, whatever the page's
 * own search setting says.
 */
export function metadataForProductPage(
  page: PublicPage | null,
  product: Pick<PublicProductSummary, "id" | "slug" | "title" | "privacy">,
  settings?: PublicSettings | null,
): Metadata {
  return {
    ...metadataForPublicPage(page, product.title, settings),
    ...(product.privacy === "unlisted"
      ? { robots: { index: false, follow: false } }
      : {}),
    alternates: { canonical: `/p/${encodeURIComponent(product.slug || product.id)}` },
  };
}

export function metadataForPublicPage(
  page: PublicPage | null,
  fallbackTitle: string,
  settings?: PublicSettings | null,
  isHomepage = false,
): Metadata {
  // Like main, page titles keep their "<page> | <site>" suffix even when the
  // school has no site title of its own.
  const siteTitle = siteTitleFor(settings);
  const siteSubtitle = settings?.subtitle?.trim() || undefined;

  let title: string;
  if (isHomepage) {
    const rawTitle = page?.title?.trim();
    const isExcludedTitle = !rawTitle || rawTitle.toLowerCase() === "homepage";
    const homeTitle = isExcludedTitle ? siteTitle : rawTitle;
    title = siteSubtitle ? `${homeTitle} | ${siteSubtitle}` : homeTitle;
  } else {
    const rawTitle = page?.title?.trim();
    const isExcludedTitle = !rawTitle || rawTitle.toLowerCase() === "homepage";
    const specificTitle = isExcludedTitle ? fallbackTitle : rawTitle;
    title =
      siteTitle && specificTitle !== siteTitle
        ? `${specificTitle} | ${siteTitle}`
        : specificTitle;
  }

  const rawDescription = page?.description?.trim();
  const description = rawDescription || siteSubtitle;

  const siteLogoUrl = siteLogoUrlFor(settings);
  const socialImage =
    imageUrl(page?.socialImage ?? null) || fallbackSocialImage(settings);
  const robots =
    page?.robotsAllowed === null || page?.robotsAllowed === undefined
      ? undefined
      : { index: page.robotsAllowed !== false, follow: page.robotsAllowed !== false };
  const canonicalPath = isHomepage
    ? "/"
    : `/${(page?.slug ?? "")
        .split("/")
        .filter(Boolean)
        .map(encodeURIComponent)
        .join("/")}`;

  return {
    title: { absolute: title },
    description,
    ...(settings?.canonicalHost ? { alternates: { canonical: canonicalPath } } : {}),
    robots,
    icons: {
      icon: siteLogoUrl,
      shortcut: siteLogoUrl,
      apple: appleTouchIconPath(settings),
    },
    openGraph: {
      title,
      description,
      type: "website",
      locale: ogLocaleFor(settings?.locale),
      images: [{ url: socialImage }],
    },
    twitter: { card: "summary_large_image", images: [socialImage] },
  };
}

/**
 * A blog post's search description and link preview: its excerpt and featured
 * image, else the site's. The layout adds the site's name to the title.
 */
export function metadataForArticle(
  article: Pick<PublicArticle, "title" | "slug" | "excerpt" | "featuredImage">,
  settings?: PublicSettings | null,
): Metadata {
  const title = article.title?.trim() || article.slug;
  const description =
    article.excerpt?.trim() || settings?.subtitle?.trim() || undefined;
  const image =
    imageUrl(article.featuredImage ?? null) || fallbackSocialImage(settings);
  return {
    title,
    description,
    alternates: { types: { "application/rss+xml": "/blog/rss.xml" } },
    openGraph: {
      title,
      description,
      type: "article",
      locale: ogLocaleFor(settings?.locale),
      images: [{ url: image }],
    },
    twitter: { card: "summary_large_image", images: [image] },
  };
}
