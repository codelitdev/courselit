import type { MediaRef } from "@courselit/api-contract";

export type CourseLitPlan = {
  id: string;
  name: string;
  description?: string;
  type: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  billingInterval?: "month" | "year" | null;
  installmentCount?: number | null;
  isDefault?: boolean;
  /** Community plans only: the creator badged the plan "Recommended". */
  recommended?: boolean;
  /** Community plans only: every published product comes with the plan. */
  includesAllProducts?: boolean;
  /** Community plans only: the published products the plan includes. */
  includedProductSummaries?: Array<{ id: string; title: string }>;
  /** Community plans only: the community spaces the plan opens. */
  unlockedSpaces?: Array<{ id: string; name: string }>;
  /** Subscription plans: the free trial the storefront offers now, in days. */
  trialDays?: number | null;
};

export type CourseLitProductPreview = {
  id: string;
  slug: string;
  kind: "course" | "download";
  title: string;
  description: string;
  leadMagnet: boolean;
  enrolled?: boolean;
  /** A signed-in learner's access is still being looked up (#1208). */
  accessPending?: boolean;
  featuredImage: MediaRef | null;
  sections: Array<{
    id: string;
    title: string;
    /** The section's drip schedule, as the public product read returns it. */
    dripEnabled?: boolean;
    dripType?: "relative-date" | "exact-date" | null;
    dripDelaySeconds?: number | null;
    dripAt?: string | null;
  }>;
  lessons: Array<{
    id: string;
    title: string;
    sectionId: string | null;
    requiresEnrollment: boolean;
    /** When the lesson opens for the signed-in learner; ISO date. */
    availableAt?: string | null;
  }>;
  plans: CourseLitPlan[];
  /** The community plans that also include this product. */
  community?: { id: string; plans: CourseLitPlan[] } | null;
};

export type CourseLitCommunityPreview = {
  id: string;
  slug: string;
  name: string;
  description: string;
  featuredImage: MediaRef | null;
  membersCount: number;
  /** False when staff approve each request to join. */
  autoAcceptMembers?: boolean;
  plans: CourseLitPlan[];
  membership?: { status?: string } | null;
};

export type CourseLitSalesPageData =
  | { resourceType: "product"; product: CourseLitProductPreview }
  | { resourceType: "community"; community: CourseLitCommunityPreview };

export type BannerResource = {
  id: string;
  slug: string;
  title: string;
  description: string;
  kind: CourseLitProductPreview["kind"] | null;
  leadMagnet: boolean;
  enrolled: boolean;
  /** Buying waits until a signed-in learner's access is known. */
  accessPending: boolean;
  membersCount: number | null;
  featuredImage: CourseLitCommunityPreview["featuredImage"];
  plans: CourseLitPlan[];
  community?: { id: string; plans: CourseLitPlan[] } | null;
  /** A section of the course unlocks later. */
  dripped: boolean;
};

/** One published offer (product or community) shown on the default homepage. */
export type CourseLitHomeOffer = {
  id: string;
  slug: string;
  kind: "course" | "download" | "community";
  title: string;
  description: string;
  featuredImage: MediaRef | null;
  /** Null means free access. */
  priceMinor: number | null;
  /** False when no plan can be bought yet; unset means on sale. */
  onSale?: boolean;
  /** How the price is billed; unset reads as a single payment. */
  planType?: "free" | "onetime" | "emi" | "subscription" | null;
  billingInterval?: "month" | "year" | null;
  installmentCount?: number | null;
  currency: string;
  membersCount?: number;
};

/** Real school data for homepage blocks; set by the storefront on the homepage only. */
export type CourseLitHomeData = { offers: CourseLitHomeOffer[] };
