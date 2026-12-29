import type { CourseLitHomeOffer } from "@courselit/page-blocks";
import type {
  CodeSnippet,
  MediaRef,
  PublicCookieConsent,
} from "@courselit/api-contract";
import type { WidgetInstance } from "@frontlit/page-builder/models";
import type { TextEditorContent } from "@frontlit/text-editor";
import { unstable_cache } from "next/cache";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import type { LearnerEvent } from "./events";
import { forwardedForHeaders } from "./forwarded-for";
import { communityHomeOffer } from "./home-community-offer";
import {
  loadPublicJson,
  readUnchangedBySave,
  shareInFlight,
} from "./public-api-json";
import { schoolCacheTag } from "./school-cache-tag";
import { storefrontHeaders } from "./storefront-identity";

const API_URL = (process.env.API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");

export interface PublicSettings {
  title: string | null;
  subtitle: string | null;
  logo: MediaRef | null;
  themeId: string | null;
  theme: Record<string, unknown> | null;
  /** The school's code snippets, in injection order; empty while the plan
   * keeps them to the owner. */
  codeSnippets: CodeSnippet[];
  canonicalHost?: string | null;
  /** The storefront origin (custom domain, else subdomain), for absolute URLs. */
  siteOrigin?: string | null;
  /** A published product (public or hidden) or a live community exists. */
  hasPublishedOffers?: boolean;
  /** The code is the owner's alone for now (a trial); fetched separately. */
  ownerOnlyCodeInjection?: boolean;
  /** The cookie consent banner; no categories means nothing to gate. */
  cookieConsent?: PublicCookieConsent;
  /** Where the "Powered by CourseLit" badge links; null hides it. */
  courseLitBadgeUrl?: string | null;
  /** Where "Report this site" links; null hides it (self-hosted servers). */
  reportAbuseUrl?: string | null;
  /** Pre-launch: robots.txt keeps every crawler out. */
  hideFromSearch?: boolean;
  /** robots.txt blocks AI training crawlers. */
  blockAiTraining?: boolean;
  /** The "email me about other products" box at checkout. */
  checkoutMarketingBox?: "ticked" | "unticked" | "hidden";
  /** The learner-side language; read it through `resolveLearnerLocale`. */
  locale?: string;
}

export interface PublicPage {
  pageId: string;
  name: string;
  slug: string;
  layout: WidgetInstance[];
  title: string | null;
  description: string | null;
  socialImage: MediaRef | null;
  robotsAllowed: boolean | null;
  publishedAt: string | null;
  updatedAt: string | null;
}

export interface PublicArticle {
  blogId: string;
  slug: string;
  title: string | null;
  content: TextEditorContent | null;
  excerpt: string | null;
  featuredImage: MediaRef | null;
  meta: Record<string, unknown>;
  author: { name: string; imageUrl: string | null } | null;
  createdAt: string;
  publishedAt: string | null;
  updatedAt: string | null;
}

function publicPath(schoolId: string, suffix: string): string {
  return `/v1/public/${encodeURIComponent(schoolId)}${suffix}`;
}

/** The visitor's forwarded chain, so a read their visit causes counts against
 * them at the API rather than against the storefront. Empty outside a request.
 * Reading it makes the page render on every visit, so only uncached reads do. */
async function visitorForwardedFor(): Promise<Record<string, string>> {
  try {
    return forwardedForHeaders(await headers());
  } catch (error) {
    unstable_rethrow(error);
    return {};
  }
}

/**
 * After a failed read, keeps the page being rendered out of the page cache: an
 * outage must not be stored as an empty site. Reading the request makes a
 * cached page's render fail, so visitors keep getting its last good copy (or
 * an error if there is none). Pages rendered per visit carry on without the data.
 */
async function keepOutOfPageCache(): Promise<void> {
  try {
    await headers();
  } catch (error) {
    unstable_rethrow(error);
  }
}

async function getFromApi<T>(
  schoolId: string,
  suffix: string,
  options: { noStore?: boolean; tags?: string[] } = {},
): Promise<T | null> {
  if (!schoolId) return null;
  const url = `${API_URL}${publicPath(schoolId, suffix)}`;
  try {
    if (options.noStore || process.env.NODE_ENV === "development") {
      return await loadPublicJson<T>(url, await visitorForwardedFor());
    }
    // Cached as parsed JSON rather than through the fetch cache, so a 404
    // ("this school has no such page") is kept too. The read
    // fills a cache for everyone, so it is made in the storefront's own name.
    const tags = options.tags ?? [schoolCacheTag(schoolId)];
    return await unstable_cache(
      () =>
        readUnchangedBySave(schoolId, () =>
          shareInFlight(url, () => loadPublicJson<T>(url, storefrontHeaders())),
        ),
      ["public-api", url],
      { revalidate: 60, tags },
    )();
  } catch (error) {
    unstable_rethrow(error);
    await keepOutOfPageCache();
    return null;
  }
}

export function getSettings(
  schoolId: string,
  options: { noStore?: boolean } = {},
): Promise<PublicSettings | null> {
  return getFromApi<PublicSettings>(schoolId, "/site/settings", options);
}

export interface PublicSitemapEntry {
  slug: string;
  title: string;
  updatedAt: string;
}

export interface PublicSitemap {
  pages: PublicSitemapEntry[];
  products: PublicSitemapEntry[];
  communities: PublicSitemapEntry[];
  blogPosts: PublicSitemapEntry[];
}

export function getSitemap(schoolId: string): Promise<PublicSitemap | null> {
  return getFromApi<PublicSitemap>(schoolId, "/site/sitemap");
}

/** Pass an empty slug to resolve the homepage. */
export function getPageBySlug(schoolId: string, slug = ""): Promise<PublicPage | null> {
  const query = new URLSearchParams({ slug });
  return getFromApi<PublicPage>(schoolId, `/site/pages?${query.toString()}`);
}

export async function listPublicArticles(
  schoolId: string,
): Promise<{ items: PublicArticle[]; total: number }> {
  const result = await getFromApi<{ items: PublicArticle[]; total: number }>(
    schoolId,
    "/site/blogs",
  );
  return result ?? { items: [], total: 0 };
}

export function getPublicArticleBySlug(
  schoolId: string,
  slug: string,
): Promise<PublicArticle | null> {
  if (!slug) return Promise.resolve(null);
  return getFromApi<PublicArticle>(schoolId, `/site/blogs/${encodeURIComponent(slug)}`);
}

export interface PublicProductSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  kind: "course" | "download";
  /** `unlisted`: only people with the link should find it. */
  privacy: "public" | "unlisted";
}

export interface PublicProductDetail extends PublicProductSummary {
  enrolled: boolean;
  leadMagnet: boolean;
  featuredImage: MediaRef | null;
  sections: Array<{ id: string; title: string }>;
  lessons: Array<{
    id: string;
    title: string;
    sectionId: string | null;
    requiresEnrollment: boolean;
  }>;
}

export interface PublicProductPlan {
  id: string;
  name: string;
  description: string;
  type: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  isDefault: boolean;
}

export interface PublicCommunitySummary {
  id: string;
  slug: string;
  name: string;
  description: string;
}

export interface PublicCommunityDetail extends PublicCommunitySummary {
  banner: string;
  autoAcceptMembers: boolean;
  joiningReasonText: string;
  featuredImage: MediaRef | null;
  membersCount: number;
  postsCount: number;
  deletedAt: string | null;
  membership?: { status?: string } | null;
}

export interface PublicCommunityPlan {
  id: string;
  name: string;
  description: string;
  type: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  isDefault: boolean;
  /** The creator badged this plan "Recommended" on the join page. */
  recommended?: boolean;
  /** Every published product comes with this plan, including later ones. */
  includesAllProducts?: boolean;
  /** Products this plan unlocks besides the community, when not all of them. */
  includedProducts?: string[];
  /** The published products in `includedProducts`, with their titles. */
  includedProductSummaries?: Array<{ id: string; title: string }>;
  /** The community spaces this plan opens. */
  unlockedSpaces?: Array<{ id: string; name: string; slug: string }>;
}

export function getPublicProduct(
  schoolId: string,
  idOrSlug: string,
): Promise<PublicProductSummary | null> {
  if (!idOrSlug) return Promise.resolve(null);
  return getFromApi<PublicProductSummary>(
    schoolId,
    `/products/${encodeURIComponent(idOrSlug)}`,
  );
}

export function getPublicProductDetail(
  schoolId: string,
  idOrSlug: string,
): Promise<PublicProductDetail | null> {
  if (!idOrSlug) return Promise.resolve(null);
  return getFromApi<PublicProductDetail>(
    schoolId,
    `/products/${encodeURIComponent(idOrSlug)}`,
  );
}

export async function getPublicProductPlans(
  schoolId: string,
  idOrSlug: string,
): Promise<PublicProductPlan[]> {
  if (!idOrSlug) return [];
  const result = await getFromApi<{ items?: PublicProductPlan[] }>(
    schoolId,
    `/products/${encodeURIComponent(idOrSlug)}/plans`,
  );
  return result?.items ?? [];
}

export function getPublicCommunity(
  schoolId: string,
  idOrSlug: string,
): Promise<PublicCommunityDetail | null> {
  if (!idOrSlug) return Promise.resolve(null);
  return getFromApi<PublicCommunityDetail>(
    schoolId,
    `/communities/${encodeURIComponent(idOrSlug)}`,
  );
}

export async function getPublicCommunityPlans(
  schoolId: string,
  idOrSlug: string,
): Promise<PublicCommunityPlan[]> {
  if (!idOrSlug) return [];
  const result = await getFromApi<{ items?: PublicCommunityPlan[] }>(
    schoolId,
    `/communities/${encodeURIComponent(idOrSlug)}/plans`,
  );
  return result?.items ?? [];
}

type PublicOfferListItem = {
  id: string;
  slug?: string;
  title?: string;
  name?: string;
  description: string;
  kind?: "course" | "download";
  featuredImage: MediaRef | null;
  currency: string;
  priceMinor: number | null;
  onSale?: boolean;
  /** How the price is billed; unset in older API responses. */
  planType?: "free" | "onetime" | "emi" | "subscription" | null;
  billingInterval?: "month" | "year" | null;
  installmentCount?: number | null;
  membersCount?: number;
};

/** The school's public catalog: up to 50 published public products. */
export async function listPublicProducts(schoolId: string): Promise<PublicOfferListItem[]> {
  const result = await getFromApi<{ items?: PublicOfferListItem[] }>(
    schoolId,
    "/products?limit=50",
  );
  return result?.items ?? [];
}

/** The school's published products and communities as homepage offers.
 * Courses and downloads first, then the community. Failures read as "none". */
export async function listPublicHomeOffers(
  schoolId: string,
): Promise<CourseLitHomeOffer[]> {
  const [products, community, communityPlans] = await Promise.all([
    getFromApi<{ items?: PublicOfferListItem[] }>(schoolId, "/products?limit=6"),
    getPublicCommunity(schoolId, "community"),
    getPublicCommunityPlans(schoolId, "community"),
  ]);
  const toOffer =
    (kind: CourseLitHomeOffer["kind"]) =>
    (item: PublicOfferListItem): CourseLitHomeOffer => ({
      id: item.id,
      slug: item.slug ?? "",
      kind: kind === "community" ? "community" : (item.kind ?? "course"),
      title: (item.title ?? item.name ?? "").trim(),
      description: item.description ?? "",
      featuredImage: item.featuredImage ?? null,
      priceMinor: item.priceMinor,
      ...(item.onSale === false ? { onSale: false } : {}),
      planType: item.planType ?? null,
      billingInterval: item.billingInterval ?? null,
      installmentCount: item.installmentCount ?? null,
      currency: item.currency,
      ...(item.membersCount !== undefined ? { membersCount: item.membersCount } : {}),
    });
  const communityOffer = communityHomeOffer(community, communityPlans);
  return [
    ...(products?.items ?? []).map(toOffer("course")),
    ...(communityOffer ? [communityOffer] : []),
  ].filter((offer) => offer.title);
}

/** The school's public events: upcoming soonest first, or past latest first. */
export async function listPublicEvents(
  schoolId: string,
  when: "upcoming" | "past",
): Promise<LearnerEvent[]> {
  const query = new URLSearchParams({ when, limit: "50" });
  const result = await getFromApi<{ items: LearnerEvent[] }>(
    schoolId,
    `/events?${query.toString()}`,
  );
  return result?.items ?? [];
}

/** One public event. Not cached: its join link comes and goes with the time. */
export function getPublicEvent(
  schoolId: string,
  eventId: string,
): Promise<LearnerEvent | null> {
  if (!eventId) return Promise.resolve(null);
  return getFromApi<LearnerEvent>(schoolId, `/events/${encodeURIComponent(eventId)}`, {
    noStore: true,
  });
}
