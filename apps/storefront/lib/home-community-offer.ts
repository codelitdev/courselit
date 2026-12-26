import type { CourseLitHomeOffer } from "@courselit/page-blocks";

type Community = {
  id: string;
  slug: string;
  name: string;
  description: string;
  featuredImage: CourseLitHomeOffer["featuredImage"];
  membersCount: number;
  enabled?: boolean;
  deletedAt?: string | null;
};

type Plan = {
  amountMinor: number;
  currency: string;
  isDefault: boolean;
  type?: CourseLitHomeOffer["planType"];
  billingInterval?: CourseLitHomeOffer["billingInterval"];
  installmentCount?: number | null;
};

/**
 * The school's community as a homepage offer, priced like the catalog: by its
 * default plan, or its first. The public community list isn't offered, so the
 * homepage asks for the school's one community by its own page (#1099). Null
 * when it isn't live.
 */
export function communityHomeOffer(
  community: Community | null,
  plans: readonly Plan[],
): CourseLitHomeOffer | null {
  if (!community || community.enabled === false || community.deletedAt) return null;
  const name = community.name.trim();
  if (!name) return null;
  const plan = plans.find((item) => item.isDefault) ?? plans[0];
  return {
    id: community.id,
    slug: community.slug,
    kind: "community",
    title: name,
    description: community.description ?? "",
    featuredImage: community.featuredImage ?? null,
    priceMinor: plan ? plan.amountMinor : null,
    ...(plan ? {} : { onSale: false }),
    planType: plan?.type ?? null,
    billingInterval: plan?.billingInterval ?? null,
    installmentCount: plan?.installmentCount ?? null,
    currency: plan?.currency ?? "USD",
    membersCount: community.membersCount,
  };
}
