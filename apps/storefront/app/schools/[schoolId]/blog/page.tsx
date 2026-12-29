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
    title: t("catalog.metadata.blog"),
    alternates: { types: { "application/rss+xml": "/blog/rss.xml" } },
  };
}

/** Rendered once per school and address, then served from the cache until the
 * school changes. Nothing here may read the
 * request. */
export const generateStaticParams = () => [];

export default async function PublicBlogPage({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}) {
  const { schoolId } = await params;
  return (
    <PublicSitePage
      pageSlug="blog"
      allowEmpty
      systemRoute="blog"
      schoolId={schoolId}
    />
  );
}
