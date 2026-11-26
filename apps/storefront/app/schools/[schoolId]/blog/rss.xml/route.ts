import { buildRssFeed } from "@frontlit/site-seo";
import { getSettings, listPublicArticles } from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";
import { siteTitle } from "@/lib/site-branding";
import { canonicalSiteHost } from "@/lib/site-seo";

/**
 * `<language>` for the channel, which `buildRssFeed` does not write yet. The
 * locale is one of the fixed learner codes, so it needs no escaping.
 */
function withChannelLanguage(xml: string, locale: string): string {
  return xml.replace("<channel>\n", `<channel>\n    <language>${locale}</language>\n`);
}

/** The school's blog as RSS 2.0: the 50 newest published posts. */
export async function GET(
  request: Request,
  context: { params: Promise<{ schoolId: string }> },
) {
  const { schoolId } = await context.params;
  const [settings, { items }, { t, locale }] = await Promise.all([
    getSettings(schoolId),
    listPublicArticles(schoolId),
    getStorefrontTranslator(schoolId),
  ]);
  const origin =
    settings?.siteOrigin?.replace(/\/$/, "") ||
    `https://${canonicalSiteHost(settings, request.headers)}`;
  const xml = buildRssFeed({
    title: t("catalog.blog.titleWithSite", { siteTitle: siteTitle(settings) }),
    description: settings?.subtitle?.trim() || null,
    feedUrl: `${origin}/blog/rss.xml`,
    siteUrl: `${origin}/blog`,
    items: items.slice(0, 50).map((post) => ({
      title: post.title ?? post.slug,
      url: `${origin}/blog/${encodeURIComponent(post.slug)}`,
      description: post.excerpt,
      pubDate: post.publishedAt,
    })),
  });
  return new Response(withChannelLanguage(xml, locale), {
    headers: { "content-type": "application/rss+xml; charset=utf-8" },
  });
}
