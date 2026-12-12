"use client";

import { formatPlanPrice, formatPrice } from "@/lib/price";
import {
  publicApiPath,
  useCheckoutMarketingBox,
  useSchoolId,
} from "@/components/school-context";
import type { MediaRef } from "@courselit/api-contract";
// Course viewing is protected, except for explicit preview tokens.
import type { TextEditorContent } from "@frontlit/text-editor";
import { TextRenderer } from "@frontlit/text-editor/renderer";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import { usePriceText } from "@/components/use-price-text";
import { useLearnerSessionState } from "@/components/auth/learner-session";
import { CourseSpaceDiscussion } from "@/components/course-space-discussion";
import { DownloadProductAction } from "@/components/download-product-action";
import { UpcomingEvents } from "@/components/events/upcoming-events";
import type { CourseViewerProduct } from "@/components/layout/course-viewer-sidebar";
import { LearnerShell } from "@/components/layout/learner-shell";
import {
  type LearnerLesson,
  LessonContent,
  LessonMediaContent,
} from "@/components/lesson-viewer";
import {
  LearnerButton as Button,
  LearnerCheckbox,
  LearnerHeader1,
  LearnerHeader4,
  LearnerText2,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
  LearnerCardImage as PageCardImage,
  LearnerLabel,
  LearnerSkeleton,
} from "@/components/themed-page-builder";
import { courseAccessAction } from "@/lib/course-access-action";
import {
  checkoutMarketingConsentBody,
  marketingConsentLabel,
} from "@/lib/checkout-marketing-consent";
import { requestLessonCompletion } from "@/lib/lesson-completion";
import { learnerHeaders } from "@/lib/school";
import { useSchoolBrand, useSchoolThemeStyle } from "@/lib/school-theme-context";

type Product = {
  id: string;
  kind: "course" | "download";
  title: string;
  description: string;
  enrolled: boolean;
  featuredImage: MediaRef | null;
  discussions: boolean;
  discussionSpaceId: string | null;
  sections: CourseViewerProduct["sections"];
  status: string;
  lessons: LearnerLesson[];
  plans?: Plan[];
};
type Plan = {
  id: string;
  name: string;
  kind: "free" | "one_time" | "subscription" | "installment";
  currency: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  status: "active" | "archived";
  isDefault: boolean;
  /** Subscription plans: the free trial on offer, in days. */
  trialDays?: number | null;
};

function ProductDescription({ value }: { value: string }) {
  const theme = useSchoolThemeStyle();
  const labels = useTextEditorLabels();
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (parsed.type === "doc" && Array.isArray(parsed.content)) {
      return (
        <TextRenderer
          json={parsed as unknown as TextEditorContent}
          theme={theme}
          labels={labels}
          className="lesson-rich-text"
        />
      );
    }
  } catch {
    // Descriptions saved before rich-text support remain plain strings.
  }
  return <LearnerText2 className="mt-2 text-muted-foreground">{value}</LearnerText2>;
}

export default function CoursePage() {
  const t = useTranslations("course");
  const tCheckout = useTranslations("checkout");
  const marketingConsentText = marketingConsentLabel(tCheckout, useSchoolBrand().title);
  const marketingBox = useCheckoutMarketingBox();
  const [marketingConsent, setMarketingConsent] = useState(marketingBox === "ticked");
  const format = useFormatter();
  const priceText = usePriceText();
  const params = useParams<{ productId: string }>();
  const productId = params.productId;
  const schoolId = useSchoolId();
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<Set<string>>(new Set());
  const [certificate, setCertificate] = useState<{
    verificationId: string;
    productTitle: string;
  } | null>(null);
  const { learner: me } = useLearnerSessionState();
  const [previewToken, setPreviewToken] = useState<string | null>(null);
  const [previewChecked, setPreviewChecked] = useState(false);

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const token =
      new URLSearchParams(window.location.search).get("preview") ?? hash.get("preview");
    setPreviewToken(token && token.trim().length > 0 ? token : null);
    setPreviewChecked(true);
  }, []);

  useEffect(() => {
    if (!previewChecked) return;
    let active = true;
    const url = previewToken
      ? `/api/v1/preview/products/${productId}`
      : publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}`);
    void fetch(url, {
      credentials: "include",
      cache: "no-store",
      headers: learnerHeaders(
        previewToken ? { "x-preview-token": previewToken } : undefined,
      ),
    }).then(async (response) => {
      if (!active) return;
      if (!response.ok) {
        setError(t("courseUnavailable"));
        setProduct(null);
        return;
      }
      const loadedProduct = (await response.json()) as Product;
      const plansResponse = await fetch(
        publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}/plans`),
        {
          credentials: "include",
          cache: "no-store",
          headers: learnerHeaders(),
        },
      );
      const plans = plansResponse.ok
        ? (((await plansResponse.json()) as { items?: Plan[] }).items ?? [])
        : [];
      setProduct({ ...loadedProduct, plans });
      if (!previewToken) {
        const progressResponse = await fetch(
          `/api/v1/learner/progress?productId=${encodeURIComponent(productId)}`,
          {
            credentials: "include",
            cache: "no-store",
            headers: learnerHeaders(),
          },
        );
        if (progressResponse.ok) {
          const progress = (await progressResponse.json()) as {
            items?: Array<{
              lessonId: string;
              completedAt: string | null;
            }>;
          };
          setCompleted(
            new Set(
              (progress.items ?? [])
                .filter((item) => item.completedAt)
                .map((item) => item.lessonId),
            ),
          );
        }
      }
    });
    return () => {
      active = false;
    };
  }, [productId, previewChecked, previewToken, schoolId, t]);

  useEffect(() => {
    if (!product) return;
    const params = new URLSearchParams(window.location.search);
    const target = window.location.hash.startsWith("#lesson-")
      ? document.getElementById(window.location.hash.slice(1))
      : null;
    if (params.get("discussion") === "open" && target) {
      window.setTimeout(
        () => target.scrollIntoView({ behavior: "smooth", block: "start" }),
        0,
      );
    }
  }, [product]);

  async function enroll() {
    setError(null);
    const response = await fetch("/api/v1/learner/memberships", {
      method: "POST",
      credentials: "include",
      headers: learnerHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        productId,
        ...(marketingBox !== "hidden"
          ? checkoutMarketingConsentBody(marketingConsent, marketingConsentText)
          : {}),
      }),
    });
    if (!response.ok) {
      if (response.status === 401) {
        window.location.assign("/login");
        return;
      }
      setError(t("access.enrollFailed"));
      return;
    }
    const refreshed = await fetch(
      publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}`),
      {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      },
    );
    if (refreshed.ok) {
      const updated = (await refreshed.json()) as Product;
      setProduct((current) => ({ ...updated, plans: current?.plans ?? [] }));
    }
  }

  async function checkout(plan: Plan) {
    setError(null);
    const response = await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
      method: "POST",
      credentials: "include",
      headers: learnerHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ productId, planId: plan.id }),
    });
    if (!response.ok) {
      if (response.status === 401) {
        window.location.assign(
          `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
        );
        return;
      }
      setError(t("access.checkoutFailed"));
      return;
    }
    const result = (await response.json()) as { id?: string };
    if (!result.id) {
      setError(t("access.checkoutSessionFailed"));
      return;
    }
    window.location.assign(`/checkout?session=${encodeURIComponent(result.id)}`);
  }

  async function complete(lessonId: string) {
    setError(null);
    const progress = await requestLessonCompletion({ lessonId, headers: learnerHeaders });
    if (!progress.ok) {
      if (progress.status === 401) {
        window.location.assign("/login");
        return;
      }
      setError(t(`completionErrors.${progress.error}`));
      return;
    }
    setCompleted((current) => new Set(current).add(lessonId));
    if (progress.courseCompleted && progress.certificateId) {
      const certificatesResponse = await fetch("/api/v1/learner/certificates", {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(),
      });
      if (certificatesResponse.ok) {
        const body = (await certificatesResponse.json()) as {
          items?: Array<{
            id: string;
            verificationId: string;
            productTitle: string;
          }>;
        };
        const issued = body.items?.find((item) => item.id === progress.certificateId);
        if (issued) setCertificate(issued);
      }
    }
  }

  const loading = !product && !error;
  const accessAction = courseAccessAction(product, previewToken);
  const firstAvailableLesson =
    product?.kind === "course"
      ? (product.lessons.find(
          (lesson) =>
            Boolean(lesson.mediaId) ||
            Boolean(lesson.content && Object.keys(lesson.content).length > 0),
        ) ?? null)
      : null;

  return (
    <LearnerShell
      user={me}
      course={product?.kind === "course" ? product : undefined}
      loading={loading}
      previewToken={previewToken}
      completedLessonIds={completed}
    >
      <div className="grid gap-7">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          {/* The title takes the row on a phone; the links wrap below it. */}
          <div className="min-w-[min(100%,20rem)] flex-1">
            {loading ? (
              <div className="grid gap-3">
                <LearnerSkeleton className="h-4 w-28" />
                <LearnerSkeleton className="h-9 w-64 max-w-full" />
              </div>
            ) : (
              <>
                <LearnerText2 className="text-muted-foreground">
                  {product?.kind === "download"
                    ? t("overview.digitalDownload")
                    : t("overview.course")}
                </LearnerText2>
                <LearnerHeader1>{product?.title ?? t("overview.product")}</LearnerHeader1>
              </>
            )}
            {product?.description ? (
              <ProductDescription value={product.description} />
            ) : null}
          </div>
          <Link
            href="/dashboard/products"
            className="shrink-0 text-sm font-medium hover:underline text-primary"
          >
            {t("backToDashboard")}
          </Link>
          {(previewToken || me) && product?.discussionSpaceId ? (
            <Link
              href={`/dashboard/s/${encodeURIComponent(product.discussionSpaceId)}`}
              className="shrink-0 text-sm font-medium text-primary hover:underline"
            >
              {t("overview.openDiscussions")}
            </Link>
          ) : null}
        </header>
        {error ? (
          <LearnerText2 role="alert" className="text-destructive">
            {error}
          </LearnerText2>
        ) : null}
        {!previewToken && me && product?.enrolled ? (
          <UpcomingEvents productId={productId} />
        ) : null}
        <PageCard>
          <PageCardContent className="grid gap-5">
            {loading ? <LearnerSkeleton className="h-10 w-40" /> : null}
            {!previewToken ? (
              <>
                {product?.kind === "download" && me && product.enrolled ? (
                  <DownloadProductAction productId={productId} />
                ) : null}
                {accessAction === "plans" ? (
                  <div className="grid gap-4">
                    <LearnerText2 className="text-muted-foreground">
                      {t("access.chooseAccess")}
                    </LearnerText2>
                    {(product?.plans ?? []).map((plan) => (
                      <div className="flex gap-2 items-center" key={plan.id}>
                        <LearnerText2 component="span">
                          {plan.kind === "installment" && plan.installmentCount
                            ? t("access.planInstallments", {
                                name: plan.name,
                                price: formatPrice(plan.amountMinor, plan.currency, {
                                  text: priceText,
                                }),
                                count: plan.installmentCount,
                              })
                            : t("access.planOption", {
                                name: plan.name,
                                price: formatPlanPrice(plan, { text: priceText }),
                              })}
                        </LearnerText2>
                        <Button type="button" onClick={() => void checkout(plan)}>
                          {plan.kind === "free" ? t("access.getAccess") : t("access.buyNow")}
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : accessAction === "enroll" ? (
                  <div className="flex flex-col items-start gap-3">
                    {marketingBox !== "hidden" ? (
                      <div className="flex items-start gap-3">
                        <LearnerCheckbox
                          id="enroll-marketing-consent"
                          checked={marketingConsent}
                          onCheckedChange={(checked) =>
                            setMarketingConsent(checked === true)
                          }
                          className="mt-0.5"
                        />
                        <LearnerLabel htmlFor="enroll-marketing-consent">
                          {marketingConsentText}
                        </LearnerLabel>
                      </div>
                    ) : null}
                    <Button type="button" onClick={() => void enroll()}>
                      {t("access.enroll")}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : null}
            {product?.kind === "course" ? (
              <>
                {product.featuredImage ? (
                  <PageCardImage
                    src={
                      product.featuredImage.thumbnailUrl ?? product.featuredImage.url
                    }
                    alt={product.featuredImage.alt || product.title}
                    className="w-full rounded-lg object-cover"
                  />
                ) : null}
                {firstAvailableLesson ? (
                  <Link
                    className="w-fit"
                    href={`/dashboard/courses/${encodeURIComponent(productId)}/${encodeURIComponent(firstAvailableLesson.id)}${previewToken ? `#preview=${encodeURIComponent(previewToken)}` : ""}`}
                  >
                    <Button type="button">
                      {product.enrolled ? t("overview.continueLearning") : t("overview.startLearning")}
                    </Button>
                  </Link>
                ) : null}
              </>
            ) : null}
            {product?.kind === "download" &&
              (product?.lessons ?? []).map((lesson) => (
                <article
                  id={`lesson-${lesson.id}`}
                  key={lesson.id}
                  className="grid gap-4 scroll-mt-6"
                >
                  <LearnerHeader4>{lesson.title}</LearnerHeader4>
                  <Link
                    className="w-fit text-sm font-medium text-primary hover:underline"
                    href={`/dashboard/courses/${encodeURIComponent(productId)}/${encodeURIComponent(lesson.id)}${previewToken ? `#preview=${encodeURIComponent(previewToken)}` : ""}`}
                  >
                    {t("overview.openLesson")}
                  </Link>
                  {lesson.mediaId ? (
                    <LessonMediaContent
                      productId={productId}
                      lesson={lesson}
                      previewToken={previewToken}
                    />
                  ) : lesson.content && Object.keys(lesson.content).length > 0 ? (
                    <LessonContent
                        content={lesson.content}
                        lessonId={lesson.id}
                        lessonTitle={lesson.title}
                        productId={productId}
                        previewToken={previewToken}
                      />
                  ) : (
                    <LearnerText2 className="text-muted-foreground">
                      {lesson.availableAt
                        ? t("lesson.unlocksOn", {
                            date: format.dateTime(new Date(lesson.availableAt), {
                              dateStyle: "medium",
                              timeStyle: "short",
                            }),
                          })
                        : t("lesson.enrollToRead")}
                    </LearnerText2>
                  )}
                  {!previewToken &&
                  (lesson.mediaId ||
                    (lesson.content && Object.keys(lesson.content).length > 0)) ? (
                    !completed.has(lesson.id) ? (
                      <Button type="button" onClick={() => void complete(lesson.id)}>
                        {t("lesson.markComplete")}
                      </Button>
                    ) : (
                      <LearnerText2>{t("lesson.lessonCompleted")}</LearnerText2>
                    )
                  ) : null}
                </article>
              ))}
            {certificate ? (
              <LearnerText2>
                <Link
                  href={`/certificates/${encodeURIComponent(certificate.verificationId)}`}
                  className="font-medium text-primary hover:underline"
                >
                  {t("overview.viewCourseCertificate")}
                </Link>
              </LearnerText2>
            ) : null}
          </PageCardContent>
        </PageCard>
      </div>
    </LearnerShell>
  );
}
