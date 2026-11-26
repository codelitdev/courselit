import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getPublicArticleBySlug } from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";

interface Props {
  params: Promise<{ schoolId: string; slug: string; id: string }>;
}

async function loadBlogArticle({
  slug,
  id,
  schoolId,
}: {
  slug: string;
  id: string;
  schoolId: string;
}) {
  const article = await getPublicArticleBySlug(schoolId, slug);
  return article?.blogId === id ? article : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { schoolId, slug, id } = await params;
  const article = await loadBlogArticle({ slug, id, schoolId });
  if (!article) {
    const { t } = await getStorefrontTranslator(schoolId);
    return { title: t("catalog.metadata.postNotFound") };
  }
  const image = article.featuredImage;
  const imageUrl = image?.url ?? null;
  return {
    title: article.title ?? article.slug,
    description: article.excerpt ?? undefined,
    openGraph: imageUrl ? { images: [{ url: imageUrl }] } : undefined,
  };
}

export default async function PublicBlogArticlePage({ params }: Props) {
  const { schoolId, slug, id } = await params;
  const article = await loadBlogArticle({ slug, id, schoolId });
  if (!article) notFound();
  if (article.blogId !== id) notFound();
  redirect(`/blog/${encodeURIComponent(article.slug)}`);
}
