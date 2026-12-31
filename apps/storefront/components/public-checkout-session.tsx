"use client";

import type { MediaRef } from "@courselit/api-contract";
import { formatMoney } from "@courselit/api-contract/money";
import {
  Button,
  Caption,
  Header1,
  Header4,
  PageCard,
  PageCardContent,
  Text2,
} from "@frontlit/page-builder/primitives";
import { Package } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { CheckoutCouponField } from "@/components/checkout-coupon-field";
import { CheckoutLoginForm } from "@/components/checkout-login-form";
import { CheckoutOrderBump } from "@/components/checkout-order-bump";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  publicApiPath,
  useCheckoutMarketingBox,
  useLegalPages,
  useSchoolId,
} from "@/components/school-context";
import {
  LearnerBadge,
  LearnerCardImage,
  LearnerCheckbox,
  LearnerLabel,
  LearnerOptionLabel,
  LearnerRadioGroup,
  LearnerRadioGroupItem,
  LearnerSkeleton,
  LearnerTextarea,
} from "@/components/themed-page-builder";
import { usePriceText } from "@/components/use-price-text";
import {
  type CheckoutCommunityOffer,
  checkoutSessionTarget,
  productCheckoutPlans,
  rememberCheckoutProduct,
  rememberedCheckoutProduct,
  visibleCheckoutPlans,
} from "@/lib/checkout-community-plans";
import {
  clearCouponCookie,
  couponErrorReason,
  couponToApply,
  couponWaitsForSignIn,
  forgetsLinkCoupon,
  readCouponCookie,
} from "@/lib/checkout-coupon";
import {
  checkoutMarketingConsentBody,
  marketingConsentLabel,
} from "@/lib/checkout-marketing-consent";
import {
  type CheckoutItemLine,
  type CheckoutOrderBump as OrderBumpOffer,
  orderBumpErrorReason,
  summaryItemLines,
  visibleOrderBump,
} from "@/lib/checkout-order-bump";
import { checkoutRenderState, checkoutSubmitLabel } from "@/lib/checkout-render-state";
import {
  type CheckoutAttemptStatus,
  checkoutSucceeded,
  thankYouAction,
  thankYouMessageKey,
  thankYouResourceName,
  thankYouTitleKey,
} from "@/lib/checkout-thank-you";
import {
  paymentLeftUnfinished,
  planToRestartWith,
  resumeStep,
} from "@/lib/checkout-resume";
import { checkoutTotal } from "@/lib/checkout-total";
import {
  type CheckoutTrialState,
  checkoutTrialNotes,
  checkoutTrialState,
  dueTodayMinor,
  pickerPlan,
  startsTrial,
} from "@/lib/checkout-trial";
import { asksJoiningReason, checkoutAwaitsApproval } from "@/lib/community-membership";
import { checkoutRefusal, useLearnerErrorMessage } from "@/lib/learner-errors";
import {
  communityCheckoutAccess,
  productsLostByUpgrade, upgradeEndsRecurringBilling,
} from "@/lib/locked-spaces";
import { formatPlanPrice, formatPrice, isFreePlan } from "@/lib/price";
import { openRazorpayCheckout, type RazorpayCheckoutData } from "@/lib/razorpay";
import { requestErrorFrom } from "@/lib/request-json";
import { learnerHeaders } from "@/lib/school";
import { useSchoolBrand, useSchoolThemeStyle } from "@/lib/school-theme-context";

type CheckoutSession = {
  id: string;
  resourceType: "product" | "community";
  resourceId: string;
  productId: string | null;
  communityId: string | null;
  planId: string;
  productTitle: string | null;
  productKind: "course" | "download" | null;
  communityName: string | null;
  planName: string;
  planDescription: string;
  planType: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  /** The first payment, after the discount code. */
  amountMinor: number;
  subtotalAmountMinor: number;
  discountAmountMinor: number;
  laterAmountMinor: number | null;
  coupon: {
    code: string;
    duration: "once" | "repeating" | "forever";
    durationPayments: number | null;
  } | null;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  status: "open" | "completed" | "expired";
  checkoutId: string | null;
  checkoutStatus: CheckoutAttemptStatus | null;
  expiresAt: string;
  /** One add-on the learner can tick, priced by the API. */
  orderBump: OrderBumpOffer | null;
  /** What the order holds: the plan, and the add-on when ticked. */
  items: CheckoutItemLine[];
  /** The free trial on offer, in days; with it, `amountMinor` is the price after. */
  trialDays: number | null;
  /** The signed-in learner can still start the trial. */
  trialAvailable: boolean;
  firstChargeAt: string | null;
  trialRequiresPaymentMethod: boolean;
  trialVerificationAmountMinor: number | null;
};

type Product = {
  title: string;
  description: string;
  featuredImage: MediaRef | null;
  autoAcceptMembers?: boolean;
  joiningReasonText?: string;
};

type Plan = {
  id: string;
  name: string;
  description: string;
  type: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  isDefault?: boolean;
  /** Community plans: every published product comes with the plan. */
  includesAllProducts?: boolean;
  includedProductSummaries?: IncludedProduct[];
  /** Subscription plans: the free trial on offer, in days. */
  trialDays?: number | null;
};

type IncludedProduct = {
  id: string;
  title: string;
};

type CheckoutData = RazorpayCheckoutData & {
  provider: "stripe" | "razorpay";
  publicKey?: string;
  orderId?: string;
  subscriptionId?: string;
  customerEmail?: string;
  customerName?: string;
};

type StartedCheckout = {
  checkoutUrl?: string | null;
  checkoutData?: CheckoutData | null;
  status?: string;
};

type Learner = {
  id: string;
  email: string;
  name: string;
  schoolId?: string;
};

type MembershipStatus = "active" | "rejected" | "pending" | null;

function fallbackPlan(session: CheckoutSession): Plan {
  return {
    id: session.planId,
    name: session.planName,
    description: session.planDescription,
    type: session.planType,
    currency: session.currency,
    amountMinor: session.amountMinor,
    billingInterval: session.billingInterval,
    installmentCount: session.installmentCount,
    isDefault: true,
    trialDays: session.trialDays,
  };
}

type CheckoutResource = Pick<CheckoutSession, "resourceType" | "resourceId">;

const RESOURCE_KEY_PREFIX = "checkout-resource:";

/**
 * The tab remembers what each checkout session was for, so an expired
 * session, which the API no longer describes, can still lead back to it.
 */
function rememberResource(sessionId: string, session: CheckoutResource) {
  try {
    window.sessionStorage.setItem(
      RESOURCE_KEY_PREFIX + sessionId,
      JSON.stringify({
        resourceType: session.resourceType,
        resourceId: session.resourceId,
      }),
    );
  } catch {
    // Storage can be unavailable; the products page is the fallback.
  }
}

function rememberedResource(sessionId: string): CheckoutResource | null {
  try {
    const stored = window.sessionStorage.getItem(RESOURCE_KEY_PREFIX + sessionId);
    if (!stored) return null;
    const value = JSON.parse(stored) as Partial<CheckoutResource>;
    if (
      (value.resourceType === "product" || value.resourceType === "community") &&
      typeof value.resourceId === "string"
    ) {
      return { resourceType: value.resourceType, resourceId: value.resourceId };
    }
  } catch {
    // Fall through to the products page.
  }
  return null;
}

/** The sales page a learner starts a new checkout from. */
function checkoutRestartPath(resource: CheckoutResource | null): string {
  if (resource?.resourceType === "community") return "/join";
  if (resource?.resourceType === "product") {
    return `/p/${encodeURIComponent(resource.resourceId)}`;
  }
  return "/products";
}

async function openResource(session: CheckoutSession, schoolId: string) {
  if (session.resourceType === "community") {
    window.location.assign("/dashboard");
    return;
  }
  let slug = session.productId ?? session.resourceId;
  try {
    const response = await fetch(
      publicApiPath(schoolId, `/products/${encodeURIComponent(session.resourceId)}`),
      {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      },
    );
    if (response.ok) {
      const product = (await response.json()) as { slug?: string };
      if (product.slug) slug = product.slug;
    }
  } catch {
    // Keep the canonical route shape even if the post-checkout refresh fails.
  }
  window.location.assign(
    `/course/${encodeURIComponent(slug)}/${encodeURIComponent(session.resourceId)}`,
  );
}

function CheckoutStatusView({
  session,
  resourceTitle,
  plan,
  membershipStatus,
  autoAcceptMembers,
  error,
  refreshing,
  onRefresh,
  paymentSubmitted,
  continuing,
  onContinue,
}: {
  session: CheckoutSession;
  /** The product or community title, once loaded. */
  resourceTitle: string | null;
  /** The plan bought, once loaded, for the products it includes. */
  plan: Plan | undefined;
  membershipStatus: MembershipStatus;
  /** A community's admission setting, once loaded. */
  autoAcceptMembers: boolean | undefined;
  error: string | null;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  /** The learner finished on the payment page; its confirmation may be late. */
  paymentSubmitted: boolean;
  continuing: boolean;
  onContinue: () => Promise<void>;
}) {
  const theme = useSchoolThemeStyle();
  const schoolId = useSchoolId();
  const t = useTranslations("checkout.status");
  const tCommon = useTranslations("common");
  const resourceName = thankYouResourceName(session, resourceTitle);
  const status = session.checkoutStatus ?? "pending";
  // A started free trial is a success too: access is ready, nothing paid yet.
  const isPaid = checkoutSucceeded(status);
  const isPending = status === "pending";
  const unfinished = paymentLeftUnfinished(status, paymentSubmitted);
  const addOn = session.items.find((item) => item.kind === "add_on") ?? null;
  // Paid, but the community approves its members: nothing to open yet.
  const awaitingApproval = checkoutAwaitsApproval({
    resourceType: session.resourceType,
    checkoutStatus: session.checkoutStatus,
    amountMinor: session.amountMinor,
    membershipStatus,
    autoAcceptMembers,
  });
  const title = t(
    unfinished ? "notCompletedTitle" : thankYouTitleKey(status, awaitingApproval),
  );
  const message = t(
    unfinished ? "notCompleted" : thankYouMessageKey(status, awaitingApproval),
  );

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 text-center">
      <div className="flex flex-col items-center gap-2">
        {resourceName ? (
          <>
            <Text2 theme={theme}>{title}</Text2>
            <Header1 theme={theme}>{resourceName}</Header1>
          </>
        ) : (
          <Header1 theme={theme}>{title}</Header1>
        )}
      </div>
      <Text2
        theme={theme}
        className={
          isPaid ? "text-green-600" : isPending ? undefined : "text-destructive"
        }
      >
        {message}
      </Text2>
      {addOn ? (
        <Text2 theme={theme} className="text-muted-foreground">
          {t(isPaid ? "addOnIncluded" : "addOnInOrder", { product: addOn.title })}
        </Text2>
      ) : null}
      {isPaid && !awaitingApproval ? (
        <IncludedProducts
          products={plan?.includedProductSummaries}
          all={plan?.includesAllProducts}
        />
      ) : null}
      {error ? (
        <Text2 theme={theme} className="text-destructive">
          {error}
        </Text2>
      ) : null}
      {isPending ? (
        <div className="flex flex-wrap justify-center gap-2">
          {unfinished ? (
            <Button
              theme={theme}
              type="button"
              onClick={() => void onContinue()}
              disabled={continuing}
            >
              {t("continuePayment")}
            </Button>
          ) : null}
          <Button
            theme={theme}
            type="button"
            variant={unfinished ? "outline" : undefined}
            onClick={() => void onRefresh()}
            disabled={refreshing || continuing}
          >
            {refreshing ? t("checking") : t("checkAgain")}
          </Button>
          {unfinished ? (
            <Link href={checkoutRestartPath(session)} prefetch={false}>
              <Button theme={theme} type="button" variant="outline">
                {tCommon("back")}
              </Button>
            </Link>
          ) : null}
        </div>
      ) : null}
      {isPaid && !awaitingApproval ? (
        <Button
          theme={theme}
          type="button"
          onClick={() => void openResource(session, schoolId)}
        >
          {t(thankYouAction(session))}
        </Button>
      ) : null}
      <Caption theme={theme} className="text-muted-foreground">
        {t("orderReference", { orderNumber: session.checkoutId ?? session.id })}
      </Caption>
    </div>
  );
}

function IncludedProducts({
  products,
  all,
}: {
  products?: IncludedProduct[];
  all?: boolean;
}) {
  const theme = useSchoolThemeStyle();
  const t = useTranslations("checkout");
  if (all) {
    return (
      <span className="mt-2 flex items-center gap-2">
        <Package aria-hidden className="size-4 text-muted-foreground" />
        <Text2 theme={theme} component="span">
          {t("everyProductIncluded")}
        </Text2>
      </span>
    );
  }
  if (!products?.length) return null;
  return (
    <span className="mt-2 flex flex-col gap-2">
      <span className="flex items-center gap-2">
        <Package aria-hidden className="size-4 text-muted-foreground" />
        <Text2 theme={theme} component="span">
          {t("includedProducts", { count: products.length })}
        </Text2>
      </span>
      <span className="flex flex-wrap gap-2">
        {products.map((product) => (
          <LearnerBadge key={product.id} variant="secondary">
            {product.title}
          </LearnerBadge>
        ))}
      </span>
    </span>
  );
}

export function PublicCheckoutSession({
  sessionId,
  paymentSubmitted: returnedAfterPaying = false,
}: {
  sessionId: string;
  /** The payment page sent the learner back after they paid. */
  paymentSubmitted?: boolean;
}) {
  const legalPages = useLegalPages();
  const theme = useSchoolThemeStyle();
  const schoolId = useSchoolId();
  const t = useTranslations("checkout");
  const errorText = useLearnerErrorMessage();
  const priceText = usePriceText();
  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [product, setProduct] = useState<Product | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  /** At a product's checkout, the community plans that also give it (#1083). */
  const [communityOffer, setCommunityOffer] = useState<CheckoutCommunityOffer | null>(
    null,
  );
  /** The product this checkout began at, kept when a community plan is picked. */
  const [productId, setProductId] = useState<string | null>(null);
  /** All of the community's plans, to describe the one an upgrade leaves. */
  const [communityPlans, setCommunityPlans] = useState<Plan[]>([]);
  // Until the plans arrive an empty list means "still loading", not "nothing
  // to buy"; telling visitors it isn't available yet sent them away.
  const [plansLoaded, setPlansLoaded] = useState(false);
  const [learner, setLearner] = useState<Learner | null>(null);
  // Each request fills in its own section; only the session gates the page.
  const [learnerChecked, setLearnerChecked] = useState(false);
  const [loginMethodsLoaded, setLoginMethodsLoaded] = useState(false);
  const [loginMethods, setLoginMethods] = useState<string[]>(["email"]);
  const [ssoDisplayName, setSsoDisplayName] = useState<string | null>(null);
  const [googleProviderId, setGoogleProviderId] = useState<string | null>("google");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [paymentSubmitted, setPaymentSubmitted] = useState(returnedAfterPaying);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The refusal was for a failed payment, which the learner can see in Purchases. */
  const [pastDue, setPastDue] = useState(false);
  // Where to start again once the session has expired (#1203).
  const [expiredRestartPath, setExpiredRestartPath] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [joiningReason, setJoiningReason] = useState("");
  // Optional and unticked by default: marketing email needs a real opt-in.
  const marketingBox = useCheckoutMarketingBox();
  const [marketingConsent, setMarketingConsent] = useState(marketingBox === "ticked");
  const marketingConsentText = marketingConsentLabel(t, useSchoolBrand().title);
  const [membershipStatus, setMembershipStatus] = useState<MembershipStatus>(null);
  /** The plan an active member is upgrading from, to open a locked space. */
  const [upgradeFromPlanId, setUpgradeFromPlanId] = useState<string | null>(null);
  const tCommon = useTranslations("common");
  const tLayout = useTranslations("layout");
  const tCoupon = useTranslations("checkout.coupon");
  const tTrial = useTranslations("checkout.trial");
  const format = useFormatter();
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);
  // Checkout sessions a code was already tried on (see couponToApply).
  const couponTried = useRef<Set<string>>(new Set());
  // The code the learner asked for, kept across plan changes even while it
  // doesn't apply to the chosen plan.
  const wantedCoupon = useRef<string | null>(null);
  const tBump = useTranslations("checkout.orderBump");
  const [bumpBusy, setBumpBusy] = useState(false);
  const [bumpError, setBumpError] = useState<string | null>(null);

  const loadSession = useCallback(
    async (checkoutSessionId: string) => {
      const response = await fetch(
        publicApiPath(
          schoolId,
          `/checkout-sessions/${encodeURIComponent(checkoutSessionId)}`,
        ),
        { credentials: "include", cache: "no-store", headers: learnerHeaders() },
      );
      if (!response.ok) {
        if (response.status === 404) {
          setExpiredRestartPath(
            checkoutRestartPath(rememberedResource(checkoutSessionId)),
          );
        }
        throw new Error(t("errors.sessionExpired"));
      }
      const nextSession = (await response.json()) as CheckoutSession;
      rememberResource(checkoutSessionId, nextSession);
      setSession(nextSession);
      setProductId(
        nextSession.resourceType === "product"
          ? nextSession.resourceId
          : rememberedCheckoutProduct(checkoutSessionId),
      );
      setSelectedPlanId((current) => current ?? nextSession.planId);
      return nextSession;
    },
    [schoolId, t],
  );

  // The three requests run in parallel and none waits for another: the form
  // renders once the session arrives, and the sign-in status and methods fill
  // in their section as they land.
  useEffect(() => {
    let active = true;
    loadSession(sessionId)
      .catch((caught) => {
        if (active) setError(errorText(caught, t("errors.loadFailed")));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    fetch("/api/v1/learner/me", {
      credentials: "include",
      cache: "no-store",
      headers: learnerHeaders(),
    })
      .then(async (response) => {
        if (response.ok && active) {
          setLearner((await response.json()) as Learner);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLearnerChecked(true);
      });
    fetch(publicApiPath(schoolId, "/login-methods"), {
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok || !active) return;
        const body = (await response.json()) as {
          loginMethods?: string[];
          googleProviderId?: string | null;
          ssoDisplayName?: string | null;
        };
        if (Array.isArray(body.loginMethods)) setLoginMethods(body.loginMethods);
        setGoogleProviderId(body.googleProviderId ?? null);
        setSsoDisplayName(body.ssoDisplayName ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoginMethodsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [errorText, loadSession, schoolId, sessionId, t]);

  // The resource and its plans depend only on what is being bought, so they
  // load once, not again each time the pending-payment poll or a plan change
  // replaces the session.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const resourceType = session?.resourceType;
  const resourceId = session?.resourceId;
  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !resourceType || !resourceId) return;
    let active = true;
    const resourcePath =
      resourceType === "product"
        ? publicApiPath(schoolId, `/products/${encodeURIComponent(resourceId)}`)
        : publicApiPath(schoolId, `/communities/${encodeURIComponent(resourceId)}`);
    const plansPath = productId
      ? publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}/plans`)
      : publicApiPath(schoolId, `/communities/${encodeURIComponent(resourceId)}/plans`);
    // Like the sales page, a product's checkout also offers the community
    // plans that include the product. Without a public community it's none.
    const communityPlansLoad: Promise<{ id: string; plans: Plan[] } | null> = productId
      ? Promise.all([
          fetch(publicApiPath(schoolId, "/communities/community"), {
            credentials: "include",
            cache: "no-store",
            headers: learnerHeaders(),
          }),
          fetch(publicApiPath(schoolId, "/communities/community/plans"), {
            credentials: "include",
            cache: "no-store",
            headers: learnerHeaders(),
          }),
        ])
          .then(async ([communityResponse, communityPlansResponse]) => {
            if (!communityResponse.ok || !communityPlansResponse.ok) return null;
            const community = (await communityResponse.json()) as { id?: string };
            const body = (await communityPlansResponse.json()) as {
              items?: Array<Plan & { includedProducts?: string[] }>;
            };
            return community.id ? { id: community.id, plans: body.items ?? [] } : null;
          })
          .catch(() => null)
      : Promise.resolve(null);
    void Promise.all([
      fetch(resourcePath, {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      }),
      fetch(plansPath, {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      }),
      communityPlansLoad,
    ])
      .then(async ([productResponse, plansResponse, community]) => {
        if (!active) return;
        if (productResponse.ok) {
          const resource = (await productResponse.json()) as Product & {
            name?: string;
            enrolled?: boolean;
            membership?: { status?: string; paymentPlanId?: string | null } | null;
          };
          setProduct({
            title: resource.title ?? resource.name ?? "",
            description: resource.description ?? "",
            featuredImage: resource.featuredImage ?? null,
            autoAcceptMembers: resource.autoAcceptMembers,
            joiningReasonText: resource.joiningReasonText,
          });
          if (session.resourceType === "product") {
            setMembershipStatus(resource.enrolled ? "active" : null);
            setUpgradeFromPlanId(null);
          } else {
            const access = communityCheckoutAccess({
              membership: resource.membership,
              planId: session.planId,
              planIsFree: session.planType === "free",
            });
            setMembershipStatus(access.status);
            setUpgradeFromPlanId(access.upgradeFromPlanId);
          }
        }
        const own = plansResponse.ok
          ? ((await plansResponse.json()) as { items?: Plan[] }).items
          : undefined;
        const ownPlans = own?.length ? own : [fallbackPlan(session)];
        setCommunityPlans(community?.plans ?? []);
        if (community && productId) {
          const offered = productCheckoutPlans(productId, ownPlans, community.plans);
          setPlans(offered.plans);
          setCommunityOffer(
            offered.communityPlanIds.length
              ? { communityId: community.id, planIds: offered.communityPlanIds }
              : null,
          );
        } else {
          setPlans(ownPlans);
          setCommunityOffer(null);
        }
      })
      .catch(() => {
        if (active) setPlans([fallbackPlan(session)]);
      })
      .finally(() => {
        if (active) setPlansLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [schoolId, resourceType, resourceId, productId]);

  useEffect(() => {
    if (!session?.checkoutId || session.checkoutStatus !== "pending") return;
    const timer = window.setInterval(() => {
      void loadSession(session.id).catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [loadSession, session?.checkoutId, session?.checkoutStatus, session?.id]);

  // The browser's back button can bring this page back as it was left, on its
  // way to the payment page: ask again where the checkout stands.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(false);
      const current = sessionRef.current;
      if (current) void loadSession(current.id).catch(() => {});
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [loadSession]);

  const selectedPlan = useMemo(
    () =>
      plans.find((plan) => plan.id === selectedPlanId) ??
      plans.find((plan) => plan.id === session?.planId) ??
      plans.find((plan) => plan.isDefault) ??
      plans[0],
    [plans, selectedPlanId, session?.planId],
  );

  const loginPath = `/checkout?session=${encodeURIComponent(session?.id ?? sessionId)}`;

  const refreshStatus = useCallback(async () => {
    setRefreshingStatus(true);
    setError(null);
    try {
      await loadSession(sessionId);
    } catch (caught) {
      setError(errorText(caught, t("errors.statusFailed")));
    } finally {
      setRefreshingStatus(false);
    }
  }, [errorText, loadSession, sessionId, t]);

  const applyCoupon = useCallback(
    async (
      code: string,
      target: CheckoutSession,
      options: { fromLink?: boolean } = {},
    ) => {
      wantedCoupon.current = code;
      setCouponBusy(true);
      setCouponError(null);
      try {
        const response = await fetch(
          publicApiPath(
            schoolId,
            `/checkout-sessions/${encodeURIComponent(target.id)}/coupon`,
          ),
          {
            method: "POST",
            credentials: "include",
            headers: learnerHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({ code }),
          },
        );
        const body = (await response.json().catch(() => null)) as unknown;
        if (!response.ok) {
          const reason = couponErrorReason(body);
          // A code from a link that doesn't fit this checkout stays out of
          // the way of the next one.
          if (options.fromLink && forgetsLinkCoupon(reason)) clearCouponCookie();
          setCouponError(
            reason ? tCoupon(`errors.${reason}`) : tCoupon("errors.generic"),
          );
          return;
        }
        setSession(body as CheckoutSession);
      } catch {
        setCouponError(tCoupon("errors.generic"));
      } finally {
        setCouponBusy(false);
      }
    },
    [schoolId, tCoupon],
  );

  async function removeCoupon() {
    if (!session) return;
    wantedCoupon.current = null;
    setCouponBusy(true);
    setCouponError(null);
    clearCouponCookie();
    try {
      const response = await fetch(
        publicApiPath(
          schoolId,
          `/checkout-sessions/${encodeURIComponent(session.id)}/coupon`,
        ),
        { method: "DELETE", credentials: "include", headers: learnerHeaders() },
      );
      if (response.ok) setSession((await response.json()) as CheckoutSession);
    } catch {
      setCouponError(tCoupon("errors.generic"));
    } finally {
      setCouponBusy(false);
    }
  }

  // Ticking the add-on (or not) asks the API for the new total.
  async function toggleOrderBump(selected: boolean) {
    if (!session) return;
    setBumpBusy(true);
    setBumpError(null);
    setNotice(null);
    try {
      const response = await fetch(
        publicApiPath(
          schoolId,
          `/checkout-sessions/${encodeURIComponent(session.id)}/order-bump`,
        ),
        selected
          ? {
              method: "POST",
              credentials: "include",
              headers: learnerHeaders({ "content-type": "application/json" }),
              body: "{}",
            }
          : { method: "DELETE", credentials: "include", headers: learnerHeaders() },
      );
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) {
        const reason = orderBumpErrorReason(body);
        if (reason) {
          // The offer went away; the refreshed session no longer shows it.
          await loadSession(session.id).catch(() => {});
          setNotice(
            tBump(
              reason === "order_bump_already_owned" ? "alreadyOwned" : "unavailable",
              {
                product: session.orderBump?.product.title ?? "",
              },
            ),
          );
          return;
        }
        setBumpError(tBump("toggleFailed"));
        return;
      }
      setSession(body as CheckoutSession);
    } catch {
      setBumpError(tBump("toggleFailed"));
    } finally {
      setBumpBusy(false);
    }
  }

  // Carry the learner's code to a newly chosen plan, or apply one a shared
  // link left behind (see lib/checkout-coupon.ts). On a checkout with a free
  // trial the code waits until the learner has signed in: the trial comes
  // first while theirs is left, and a code still applies once it's used.
  const learnerKnown = learner ? true : learnerChecked ? false : undefined;
  useEffect(() => {
    if (!session) return;
    if (couponWaitsForSignIn(checkoutTrialState(session, { signedIn: learnerKnown }))) {
      return;
    }
    const next = couponToApply({
      session,
      wantedCode: wantedCoupon.current,
      linkCode: readCouponCookie(document.cookie),
      tried: couponTried.current,
    });
    couponTried.current.add(session.id);
    if (next) void applyCoupon(next.code, session, { fromLink: next.fromLink });
  }, [applyCoupon, session, learnerKnown]);

  async function createSessionForPlan(plan: Plan) {
    if (!session) throw new Error(t("errors.unavailable"));
    const response = await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
      method: "POST",
      credentials: "include",
      headers: learnerHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        // A community plan offered at a product's checkout switches it to the community.
        ...checkoutSessionTarget(session, plan.id, communityOffer, productId),
        planId: plan.id,
      }),
    });
    if (!response.ok) {
      throw checkoutRefusal(
        response.status,
        await response.json().catch(() => null),
        t("errors.selectPlanFailed"),
      );
    }
    const nextSession = (await response.json()) as CheckoutSession;
    if (productId && nextSession.resourceType === "community") {
      rememberCheckoutProduct(nextSession.id, productId);
    }
    // The learner's code follows them to the new plan, where it applies.
    setSession(nextSession);
    setSelectedPlanId(nextSession.planId);
    setCouponError(null);
    window.history.replaceState(
      null,
      "",
      `/checkout?session=${encodeURIComponent(nextSession.id)}`,
    );
    return nextSession;
  }

  async function selectPlan(plan: Plan) {
    if (!session || plan.id === selectedPlanId || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setSelectedPlanId(plan.id);
    try {
      await createSessionForPlan(plan);
    } catch (caught) {
      setSelectedPlanId(session.planId);
      setError(errorText(caught, t("errors.selectPlanFailed")));
    } finally {
      setBusy(false);
    }
  }

  async function payInPage(data: CheckoutData, activeSession: CheckoutSession) {
    const outcome = await openRazorpayCheckout({
      data,
      name:
        product?.title ??
        activeSession.productTitle ??
        activeSession.communityName ??
        t("title"),
      description: activeSession.planName,
      text: {
        loadFailed: t("razorpay.loadFailed"),
        misconfigured: t("razorpay.misconfigured"),
        unavailable: t("razorpay.unavailable"),
      },
    });
    if (outcome === "submitted") setPaymentSubmitted(true);
    await loadSession(activeSession.id);
    if (outcome === "submitted") setNotice(t("paymentSubmitted"));
  }

  /** Opens a new checkout for what an unfinished one can no longer sell. */
  async function restartCheckout(stale: CheckoutSession) {
    const resource = encodeURIComponent(stale.resourceId);
    const plansResponse = await fetch(
      publicApiPath(
        schoolId,
        stale.resourceType === "community"
          ? `/communities/${resource}/plans`
          : `/products/${resource}/plans`,
      ),
      { credentials: "include", cache: "no-store", headers: learnerHeaders() },
    );
    const plan = plansResponse.ok
      ? planToRestartWith(
          ((await plansResponse.json()) as { items?: Plan[] }).items ?? [],
          stale.planId,
        )
      : null;
    const response = plan
      ? await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
          method: "POST",
          credentials: "include",
          headers: learnerHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            ...checkoutSessionTarget(stale, stale.planId, null, null),
            planId: plan.id,
          }),
        })
      : null;
    if (!response?.ok) {
      window.location.assign(checkoutRestartPath(stale));
      return;
    }
    const next = (await response.json()) as CheckoutSession;
    if (productId && next.resourceType === "community") {
      rememberCheckoutProduct(next.id, productId);
    }
    // Their discount code follows them if it still fits; the new checkout
    // shows the price either way before anything is paid.
    if (stale.coupon) {
      await fetch(
        publicApiPath(
          schoolId,
          `/checkout-sessions/${encodeURIComponent(next.id)}/coupon`,
        ),
        {
          method: "POST",
          credentials: "include",
          headers: learnerHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ code: stale.coupon.code }),
        },
      ).catch(() => {});
    }
    window.location.assign(`/checkout?session=${encodeURIComponent(next.id)}`);
  }

  /** Takes a learner who came back without paying to the same payment again. */
  async function continuePayment() {
    if (!session || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/learner/checkout-sessions/${encodeURIComponent(session.id)}/checkout`,
        {
          method: "POST",
          credentials: "include",
          headers: learnerHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            returnUrl: `${window.location.origin}/checkout?session=${encodeURIComponent(session.id)}`,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as StartedCheckout | null;
      const step = resumeStep({ ok: response.ok, status: response.status, body });
      if (step === "error") throw requestErrorFrom(response.status, body);
      if (step === "pay") {
        if (body?.checkoutUrl) window.location.assign(body.checkoutUrl);
        else if (body?.checkoutData) await payInPage(body.checkoutData, session);
        return;
      }
      // Paid meanwhile? Then show that, and never open a second checkout.
      const latest = await loadSession(session.id).catch(() => session);
      if (step === "restart" && latest.checkoutStatus === "pending") {
        await restartCheckout(latest);
      }
    } catch (caught) {
      setError(errorText(caught, t("errors.continueFailed")));
    } finally {
      setBusy(false);
    }
  }

  async function continueCheckout() {
    // Wait for a code being applied or removed, so the price is final.
    if (!learner || !session || !selectedPlan || couponBusy || bumpBusy) return;
    setBusy(true);
    setError(null);
    setPastDue(false);
    setNotice(null);
    try {
      const activeSession =
        session.planId === selectedPlan.id && session.status === "open"
          ? session
          : await createSessionForPlan(selectedPlan);
      const response = await fetch(
        `/api/v1/learner/checkout-sessions/${encodeURIComponent(activeSession.id)}/checkout`,
        {
          method: "POST",
          credentials: "include",
          headers: learnerHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            returnUrl: `${window.location.origin}/checkout?session=${encodeURIComponent(activeSession.id)}`,
            joiningReason: asksJoiningReason({
              resourceType: session.resourceType,
              autoAcceptMembers: product?.autoAcceptMembers,
            })
              ? joiningReason.trim()
              : "",
            ...(marketingBox !== "hidden"
              ? checkoutMarketingConsentBody(marketingConsent, marketingConsentText)
              : {}),
          }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          details?: { reason?: string };
        } | null;
        const couponReason = couponErrorReason(body);
        if (couponReason) {
          // A code applied before signing in gives way to the learner's
          // trial: the API took it off, so show the trial price.
          if (couponReason === "coupon_trial_unsupported") {
            await loadSession(activeSession.id).catch(() => {});
          }
          setCouponError(tCoupon(`errors.${couponReason}`));
          return;
        }
        const bumpReason = orderBumpErrorReason(body);
        if (bumpReason) {
          // Take the add-on off the order so the learner can pay for the rest
          // at the price shown.
          const offerTitle = activeSession.orderBump?.product.title ?? "";
          const cleared = await fetch(
            publicApiPath(
              schoolId,
              `/checkout-sessions/${encodeURIComponent(activeSession.id)}/order-bump`,
            ),
            { method: "DELETE", credentials: "include", headers: learnerHeaders() },
          );
          if (cleared.ok) setSession((await cleared.json()) as CheckoutSession);
          else await loadSession(activeSession.id).catch(() => {});
          setNotice(
            tBump(
              bumpReason === "order_bump_already_owned"
                ? "alreadyOwned"
                : "unavailable",
              {
                product: offerTitle,
              },
            ),
          );
          return;
        }
        if (body?.details?.reason === "already_member") {
          setMembershipStatus("active");
          return;
        }
        if (body?.details?.reason === "membership_rejected") {
          setMembershipStatus("rejected");
          return;
        }
        if (body?.details?.reason === "checkout_refused") {
          throw new Error(t("errors.paymentsRefused"));
        }
        if (body?.details?.reason === "subscription_past_due") {
          setPastDue(true);
          throw new Error(t("errors.subscriptionPastDue"));
        }
        if (body?.details?.reason === "provider_unavailable") {
          throw new Error(t("errors.providerUnavailable"));
        }
        if (body?.details?.reason === "plan_change_unavailable") {
          throw requestErrorFrom(response.status, body);
        }
        throw checkoutRefusal(response.status, body, t("errors.startFailed"));
      }
      const checkout = (await response.json()) as StartedCheckout;
      if (activeSession.coupon) clearCouponCookie();
      if (checkout.checkoutUrl) {
        window.location.assign(checkout.checkoutUrl);
        return;
      }
      if (checkout.checkoutData?.provider === "razorpay") {
        await payInPage(checkout.checkoutData, activeSession);
        return;
      }
      if (
        checkoutSucceeded((checkout.status ?? null) as CheckoutAttemptStatus | null)
      ) {
        await openResource(activeSession, schoolId);
        return;
      }
      setNotice(t("paymentProcessing"));
      await loadSession(activeSession.id);
    } catch (caught) {
      setError(errorText(caught, t("errors.continueFailed")));
    } finally {
      setBusy(false);
    }
  }

  // An upgrading member picks among the paid plans other than their own.
  const visiblePlans = visibleCheckoutPlans(plans, communityOffer, upgradeFromPlanId);
  const signedIn = learnerKnown;
  const view = checkoutRenderState({
    sessionSettled: !loading,
    hasSession: Boolean(session),
    signedIn,
    loginMethodsLoaded,
    plansLoaded,
    planCount: visiblePlans.length,
  });
  if (view.page === "loading") return <CourseLitLoading label={t("loading")} />;
  if (!session && expiredRestartPath) {
    return (
      <div className="flex flex-col items-start gap-4">
        <Text2 theme={theme}>{t("errors.sessionExpired")}</Text2>
        <Link href={expiredRestartPath} prefetch={false}>
          <Button theme={theme} type="button">
            {t("startAgain")}
          </Button>
        </Link>
      </div>
    );
  }
  if (view.page === "unavailable" || !session) {
    return <Text2 theme={theme}>{error ?? t("errors.unavailable")}</Text2>;
  }
  // Before the plans load, the session's own plan says whether it is free.
  const knownPlan = selectedPlan ?? fallbackPlan(session);
  const freePlan = isFreePlan(knownPlan);
  const sessionMatchesPlan = !selectedPlan || session.planId === selectedPlan.id;
  // A paid plan a discount code makes free for good is taken without payment.
  const freeCheckout =
    freePlan ||
    (sessionMatchesPlan &&
      session.planType !== "free" &&
      session.amountMinor === 0 &&
      session.laterAmountMinor === null);
  const recurring = session.planType === "subscription" || session.planType === "emi";
  // A member upgrading their plan was let in already.
  const needsJoiningReason =
    !upgradeFromPlanId &&
    asksJoiningReason({
      resourceType: session.resourceType,
      autoAcceptMembers: product?.autoAcceptMembers,
    });
  // Whether the learner's trial is left holds for the whole product or
  // community; what the summary says holds only for the session's own plan.
  const resourceTrial = checkoutTrialState(session, { signedIn });
  const trial: CheckoutTrialState = sessionMatchesPlan
    ? resourceTrial
    : { kind: "none" };
  const trialNotes = checkoutTrialNotes(trial, {
    verificationAmountMinor: session.trialVerificationAmountMinor,
  });
  // A product's own plan isn't in the community's list, so it loses nothing.
  const lostProducts = productsLostByUpgrade(
    communityPlans.length ? communityPlans : plans,
    upgradeFromPlanId,
    selectedPlan?.id,
  );
  const orderBump = visibleOrderBump(session, { sessionMatchesPlan });
  const itemLines = sessionMatchesPlan ? summaryItemLines(session) : [];

  const summary = checkoutTotal(
    selectedPlan && !sessionMatchesPlan
      ? { ...selectedPlan, laterAmountMinor: null, hasAddOn: false }
      : {
          type: session.planType,
          amountMinor: session.amountMinor,
          currency: session.currency,
          billingInterval: session.billingInterval,
          installmentCount: session.installmentCount,
          laterAmountMinor: session.laterAmountMinor,
          hasAddOn: session.items.some((item) => item.kind === "add_on"),
        },
    priceText,
  );

  const submitLabel = checkoutSubmitLabel({
    busy,
    resourceType: session.resourceType,
    plansLoaded,
    freePlan: freeCheckout,
    needsJoiningReason,
    startsTrial: startsTrial(trial),
  });

  // A checkout this session already started shows its own result, even once
  // the purchase has made the learner a member.
  const sessionStarted = Boolean(session.checkoutId) || session.status === "completed";
  const accessTitle = product?.title || session.productTitle || session.communityName;
  if (
    !sessionStarted &&
    (membershipStatus === "active" || membershipStatus === "rejected")
  ) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 text-center">
        <Header1 theme={theme}>
          {membershipStatus === "active"
            ? t("access.alreadyTitle")
            : t("access.deniedTitle")}
        </Header1>
        <Text2 theme={theme}>
          {membershipStatus === "active"
            ? accessTitle
              ? t("access.alreadyBody", { title: accessTitle })
              : t("access.alreadyBodyUntitled", { resourceType: session.resourceType })
            : t("access.deniedBody")}
        </Text2>
        {membershipStatus === "active" ? (
          <Button
            theme={theme}
            type="button"
            onClick={() => void openResource(session, schoolId)}
          >
            {session.resourceType === "community"
              ? t("access.goToCommunity")
              : session.productKind === "download"
                ? t("access.openDownload")
                : t("access.openCourse")}
          </Button>
        ) : null}
      </div>
    );
  }

  if (session.checkoutId || session.status === "completed") {
    return (
      <CheckoutStatusView
        session={session}
        resourceTitle={product?.title ?? null}
        plan={plans.find((plan) => plan.id === session.planId)}
        membershipStatus={membershipStatus}
        autoAcceptMembers={product?.autoAcceptMembers}
        error={error}
        refreshing={refreshingStatus}
        onRefresh={refreshStatus}
        paymentSubmitted={paymentSubmitted}
        continuing={busy}
        onContinue={continuePayment}
      />
    );
  }
  if (error) {
    return (
      <div className="flex flex-col items-start gap-4">
        <Text2 theme={theme} role="alert">
          {error}
        </Text2>
        <div className="flex flex-wrap gap-2">
          <Button theme={theme} type="button" onClick={() => setError(null)}>
            {tLayout("tryAgain")}
          </Button>
          <Link href={checkoutRestartPath(session)} prefetch={false}>
            <Button theme={theme} type="button" variant="outline">
              {tCommon("back")}
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    // Narrow screens stack main, summary, then the buy button, so the
    // discount code field comes before the button that completes the
    // purchase. Wide screens keep the summary beside the form (#1178).
    <div className="grid w-full items-start gap-x-8 gap-y-10 md:grid-cols-[minmax(0,1fr)_22.5rem] md:grid-rows-[auto_1fr] md:gap-y-4">
      <main className="flex min-w-0 flex-col gap-9 md:col-start-1 md:row-start-1">
        <Header1 theme={theme}>{t("title")}</Header1>

        <section className="flex flex-col gap-4">
          <Header4 theme={theme}>{t("personalInformation")}</Header4>
          {view.personalInfo === "skeleton" ? (
            <div
              role="status"
              aria-label={t("loading")}
              className="flex flex-col gap-3"
            >
              <LearnerSkeleton className="h-10 w-full" />
              <LearnerSkeleton className="h-10 w-40" />
            </div>
          ) : learner ? (
            <div className="flex flex-col gap-2 text-sm">
              <Text2 theme={theme} component="span">
                {t.rich("learnerEmail", {
                  email: learner.email,
                  b: (chunks) => <strong>{chunks}</strong>,
                })}
              </Text2>
              <Text2 theme={theme} component="span">
                {t.rich("learnerName", {
                  name: learner.name,
                  b: (chunks) => <strong>{chunks}</strong>,
                })}
              </Text2>
            </div>
          ) : (
            <CheckoutLoginForm
              checkoutPath={loginPath}
              loginMethods={loginMethods}
              ssoDisplayName={ssoDisplayName}
              googleProviderId={googleProviderId}
              onComplete={(signedIn) => {
                // Prices, the trial and the add-on offer depend on who is
                // buying (an add-on the learner already owns isn't offered,
                // a code gives way to their trial). The learner counts as
                // signed in once the session says what they get, so the page
                // never shows the anonymous session as theirs, and a waiting
                // code is applied to the session as they see it.
                void loadSession(session.id)
                  .catch(() => {})
                  .finally(() => setLearner(signedIn));
              }}
            />
          )}
          {legalPages.terms ? (
            <Text2 theme={theme} className="text-muted-foreground">
              {t.rich("termsNotice", {
                link: (chunks) => (
                  <Link href="/terms" prefetch={false} className="underline">
                    {chunks}
                  </Link>
                ),
              })}
            </Text2>
          ) : null}
        </section>

        <section className="flex flex-col gap-4">
          <Header4 theme={theme}>{t("selectPlan")}</Header4>
          {upgradeFromPlanId ? (
            <Text2 theme={theme} className="text-muted-foreground">
              {t(
                upgradeEndsRecurringBilling(
                  communityPlans.length ? communityPlans : plans,
                  upgradeFromPlanId,
                )
                  ? "upgradeNoticeRecurring"
                  : "upgradeNotice",
              )}
            </Text2>
          ) : null}
          {view.plans === "list" ? (
            <LearnerRadioGroup
              value={selectedPlanId ?? undefined}
              onValueChange={(planId) => {
                const plan = visiblePlans.find((candidate) => candidate.id === planId);
                if (plan) void selectPlan(plan);
              }}
              disabled={!learner || busy}
              className="flex flex-col gap-3"
            >
              {visiblePlans.map((plan) => {
                const selected = selectedPlan?.id === plan.id;
                return (
                  <LearnerOptionLabel
                    key={plan.id}
                    theme={theme}
                    htmlFor={`checkout-plan-${plan.id}`}
                    className={`flex min-h-28 cursor-pointer items-start gap-3 px-4 py-4 transition-colors ${
                      selected ? "border-primary ring-1 ring-primary" : "border-border"
                    } ${!learner ? "cursor-not-allowed opacity-70" : "hover:bg-muted/40"}`}
                  >
                    <LearnerRadioGroupItem
                      id={`checkout-plan-${plan.id}`}
                      value={plan.id}
                      className="mt-1 shrink-0"
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <Text2 theme={theme} component="span" className="font-semibold">
                        {plan.name}
                      </Text2>
                      {plan.description ? (
                        <Text2
                          theme={theme}
                          component="span"
                          className="text-muted-foreground"
                        >
                          {plan.description}
                        </Text2>
                      ) : null}
                      <Text2 theme={theme} component="span" className="font-semibold">
                        {formatPlanPrice(pickerPlan(plan, resourceTrial), {
                          text: priceText,
                        })}
                      </Text2>
                      <IncludedProducts
                        products={plan.includedProductSummaries}
                        all={plan.includesAllProducts}
                      />
                    </span>
                  </LearnerOptionLabel>
                );
              })}
            </LearnerRadioGroup>
          ) : view.plans === "empty" ? (
            <Text2 theme={theme}>
              {t("notAvailable", { resourceType: session.resourceType })}
            </Text2>
          ) : (
            <div
              role="status"
              aria-label={t("loadingPlans")}
              className="flex flex-col gap-3"
            >
              <LearnerSkeleton className="min-h-28 w-full" />
            </div>
          )}

          {lostProducts && selectedPlan ? (
            <Text2 theme={theme} role="status">
              {lostProducts === "all"
                ? t("upgradeEndsAllProducts", { plan: selectedPlan.name })
                : t("upgradeEndsProducts", {
                    items: format.list(lostProducts),
                    plan: selectedPlan.name,
                  })}
            </Text2>
          ) : null}

          {orderBump ? (
            <CheckoutOrderBump
              bump={orderBump}
              currency={session.currency}
              busy={bumpBusy}
              disabled={!learner || busy || couponBusy}
              error={bumpError}
              onToggle={(selected) => void toggleOrderBump(selected)}
            />
          ) : null}

          {needsJoiningReason ? (
            <LearnerLabel htmlFor="joining-reason" className="flex flex-col gap-3">
              {product?.joiningReasonText || t("joiningReasonDefault")}
              <LearnerTextarea
                id="joining-reason"
                value={joiningReason}
                onChange={(event) => setJoiningReason(event.target.value)}
                maxLength={2000}
                rows={5}
                placeholder={t("joiningReasonPlaceholder")}
              />
              {freePlan ? null : (
                <Text2 theme={theme} component="span" className="text-muted-foreground">
                  {t("paidApprovalNotice")}
                </Text2>
              )}
            </LearnerLabel>
          ) : null}

          {marketingBox !== "hidden" ? (
            <div className="flex items-start gap-3">
              <LearnerCheckbox
                id="checkout-marketing-consent"
                checked={marketingConsent}
                disabled={!learner || busy}
                onCheckedChange={(checked) => setMarketingConsent(checked === true)}
                className="mt-0.5"
              />
              <LearnerLabel htmlFor="checkout-marketing-consent">
                {marketingConsentText}
              </LearnerLabel>
            </div>
          ) : null}
        </section>
      </main>

      <aside className="md:col-start-2 md:row-span-2 md:row-start-1 md:pt-16">
        <PageCard theme={theme}>
          <PageCardContent theme={theme} className="flex flex-col gap-5">
            <Header4 theme={theme}>{t("orderSummary")}</Header4>
            <div className="flex items-center gap-3">
              {product?.featuredImage ? (
                <LearnerCardImage
                  theme={theme}
                  src={product.featuredImage.thumbnailUrl ?? product.featuredImage.url}
                  alt={product.featuredImage.alt || product.title}
                  className="size-14 shrink-0 border object-cover"
                />
              ) : (
                <PageCard
                  aria-hidden
                  className="size-14 shrink-0 border-dashed bg-muted/30 p-0"
                >
                  <span aria-hidden />
                </PageCard>
              )}
              <div className="min-w-0">
                <Text2 theme={theme} className="truncate font-semibold">
                  {product?.title ?? session.productTitle ?? session.communityName}
                </Text2>
                <Caption theme={theme}>
                  {selectedPlan?.name ?? session.planName}
                </Caption>
              </div>
            </div>
            {itemLines.length ? (
              <ul className="flex flex-col gap-2 border-t border-border pt-4">
                {itemLines.map((line) => (
                  <li key={line.kind} className="flex justify-between gap-4">
                    <span className="flex min-w-0 flex-col">
                      <Text2 theme={theme} component="span" className="truncate">
                        {line.title}
                      </Text2>
                      <Caption theme={theme}>
                        {line.kind === "add_on" ? tBump("addOnLine") : line.planName}
                      </Caption>
                    </span>
                    <Text2 theme={theme} component="span">
                      {line.kind === "main"
                        ? formatPlanPrice(
                            {
                              type: session.planType,
                              amountMinor: line.amountMinor,
                              currency: session.currency,
                              billingInterval: session.billingInterval,
                              installmentCount: session.installmentCount,
                            },
                            { text: priceText },
                          )
                        : formatPrice(line.amountMinor, session.currency, {
                            text: priceText,
                          })}
                    </Text2>
                  </li>
                ))}
              </ul>
            ) : null}
            {session.planType !== "free" && sessionMatchesPlan ? (
              <div className="border-t border-border pt-4">
                <CheckoutCouponField
                  appliedCode={session.coupon?.code ?? null}
                  busy={couponBusy}
                  error={couponError}
                  disabled={busy || bumpBusy}
                  onApply={(code) => void applyCoupon(code, session)}
                  onRemove={() => void removeCoupon()}
                />
              </div>
            ) : null}
            {sessionMatchesPlan && session.discountAmountMinor > 0 ? (
              <div className="flex flex-col gap-2 border-t border-border pt-4">
                <div className="flex justify-between gap-4">
                  <Text2 theme={theme} component="span">
                    {tCoupon("subtotal")}
                  </Text2>
                  <Text2 theme={theme} component="span">
                    {formatPrice(session.subtotalAmountMinor, session.currency, {
                      text: priceText,
                    })}
                  </Text2>
                </div>
                <div className="flex justify-between gap-4">
                  <Text2 theme={theme} component="span">
                    {tCoupon("discount", { code: session.coupon?.code ?? "" })}
                  </Text2>
                  <Text2 theme={theme} component="span">
                    −
                    {formatMoney(session.discountAmountMinor, session.currency, {
                      locale: priceText.locale,
                    })}
                  </Text2>
                </div>
              </div>
            ) : null}
            <div className="flex items-end justify-between gap-4 border-t border-border pt-4">
              <div className="flex flex-col gap-1">
                <Text2 theme={theme} component="span" className="font-semibold">
                  {/* An installment plan charges one payment now, not its
                      total (#1204). */}
                  {startsTrial(trial) || knownPlan.type === "emi"
                    ? t("dueToday")
                    : t("total")}
                </Text2>
                <Caption theme={theme}>
                  {selectedPlan?.type === "free" ? t("freePlan") : selectedPlan?.name}
                </Caption>
              </div>
              <Text2 theme={theme} component="span" className="text-lg font-semibold">
                {startsTrial(trial)
                  ? // Nothing is due today: "$0.00", not "Free".
                    formatMoney(dueTodayMinor(session, trial), session.currency, {
                      locale: priceText.locale,
                    })
                  : summary.total}
              </Text2>
            </div>
            {summary.terms ? (
              <Text2 theme={theme} component="span" className="font-semibold">
                {summary.terms}
              </Text2>
            ) : null}
            {trial.kind === "available" ? (
              <Text2 theme={theme} component="span" className="font-semibold">
                {formatPlanPrice(
                  {
                    type: session.planType,
                    amountMinor: session.amountMinor,
                    currency: session.currency,
                    billingInterval: session.billingInterval,
                    trialDays: trial.days,
                  },
                  { text: priceText },
                )}
              </Text2>
            ) : null}
            {trialNotes.map((note) => (
              <Caption key={note.key} theme={theme}>
                {note.key === "firstCharge"
                  ? tTrial("firstCharge", {
                      date: format.dateTime(note.date, { dateStyle: "long" }),
                    })
                  : note.key === "verificationCharge"
                    ? tTrial("verificationCharge", {
                        amount: formatMoney(note.amountMinor, session.currency, {
                          compact: true,
                          locale: priceText.locale,
                        }),
                      })
                    : tTrial(note.key)}
              </Caption>
            ))}
            {sessionMatchesPlan &&
            recurring &&
            session.coupon &&
            session.discountAmountMinor > 0 ? (
              <Caption theme={theme}>
                {session.laterAmountMinor === null
                  ? tCoupon("durationForever")
                  : session.coupon.duration === "repeating" &&
                      session.coupon.durationPayments
                    ? tCoupon("durationRepeating", {
                        count: session.coupon.durationPayments,
                      })
                    : tCoupon("durationOnce")}{" "}
                {session.laterAmountMinor !== null
                  ? tCoupon("laterPayments", {
                      price: formatPrice(session.laterAmountMinor, session.currency, {
                        text: priceText,
                      }),
                    })
                  : null}
              </Caption>
            ) : null}
          </PageCardContent>
        </PageCard>
      </aside>

      <div className="flex min-w-0 flex-col gap-4 md:col-start-1 md:row-start-2">
        {notice ? <Text2 theme={theme}>{notice}</Text2> : null}
        {error ? (
          <Text2 theme={theme} className="text-destructive">
            {error}
          </Text2>
        ) : null}
        {error && pastDue ? (
          <Link href="/dashboard/account/purchases">
            <Button theme={theme} type="button" variant="outline">
              {t("errors.viewPurchases")}
            </Button>
          </Link>
        ) : null}
        <Button
          theme={theme}
          type="button"
          disabled={
            !learner ||
            !selectedPlan ||
            !submitLabel ||
            busy ||
            couponBusy ||
            bumpBusy ||
            session.checkoutStatus === "pending" ||
            (needsJoiningReason && !joiningReason.trim())
          }
          onClick={() => void continueCheckout()}
          className="w-fit"
        >
          {submitLabel ? t(submitLabel) : <LearnerSkeleton className="h-4 w-28" />}
        </Button>
      </div>
    </div>
  );
}
