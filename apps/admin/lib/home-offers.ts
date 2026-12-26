import type { CourseLitHomeOffer } from "@courselit/page-blocks";
import { websiteRequest } from "./website-content";

/** The public product and community fields a homepage offer shows. */
type PublicProduct = Omit<CourseLitHomeOffer, "kind" | "membersCount"> & {
  kind?: "course" | "download";
};
type PublicCommunity = {
  id: string;
  slug: string;
  name: string;
  description: string;
  featuredImage: CourseLitHomeOffer["featuredImage"];
  membersCount: number;
  enabled?: boolean;
  deletedAt?: string | null;
};
type PublicPlan = {
  amountMinor: number;
  currency: string;
  isDefault: boolean;
  type?: CourseLitHomeOffer["planType"];
  billingInterval?: CourseLitHomeOffer["billingInterval"];
  installmentCount?: number | null;
};

/**
 * The homepage's offers as the storefront builds them (`listPublicHomeOffers`):
 * published public products, then the community at its default plan's price.
 */
export function homeOffers(
  products: readonly PublicProduct[],
  community: PublicCommunity | null,
  plans: readonly PublicPlan[],
): CourseLitHomeOffer[] {
  const offers: CourseLitHomeOffer[] = products.map((product) => ({
    id: product.id,
    slug: product.slug ?? "",
    kind: product.kind ?? "course",
    title: (product.title ?? "").trim(),
    description: product.description ?? "",
    featuredImage: product.featuredImage ?? null,
    priceMinor: product.priceMinor,
    ...(product.onSale === false ? { onSale: false } : {}),
    planType: product.planType ?? null,
    billingInterval: product.billingInterval ?? null,
    installmentCount: product.installmentCount ?? null,
    currency: product.currency,
  }));
  if (community && community.enabled !== false && !community.deletedAt) {
    const plan = plans.find((item) => item.isDefault) ?? plans[0];
    offers.push({
      id: community.id,
      slug: community.slug,
      kind: "community",
      title: community.name.trim(),
      description: community.description ?? "",
      featuredImage: community.featuredImage ?? null,
      priceMinor: plan ? plan.amountMinor : null,
      ...(plan ? {} : { onSale: false }),
      planType: plan?.type ?? null,
      billingInterval: plan?.billingInterval ?? null,
      installmentCount: plan?.installmentCount ?? null,
      currency: plan?.currency ?? "USD",
      membersCount: community.membersCount,
    });
  }
  return offers.filter((offer) => offer.title);
}

/** What visitors get on the homepage now. Anything that can't load reads as none. */
export async function loadHomeOffers(schoolId: string): Promise<CourseLitHomeOffer[]> {
  const base = `/api/v1/public/${encodeURIComponent(schoolId)}`;
  const [products, community, plans] = await Promise.all([
    websiteRequest<{ items?: PublicProduct[] }>(
      schoolId,
      `${base}/products?limit=6`,
    ).catch(() => null),
    websiteRequest<PublicCommunity>(schoolId, `${base}/communities/community`).catch(
      () => null,
    ),
    websiteRequest<{ items?: PublicPlan[] }>(
      schoolId,
      `${base}/communities/community/plans`,
    ).catch(() => null),
  ]);
  return homeOffers(products?.items ?? [], community, plans?.items ?? []);
}
