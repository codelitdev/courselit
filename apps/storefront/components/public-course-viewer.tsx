"use client";

import type { MediaRef } from "@courselit/api-contract";
import type { TextEditorContent } from "@frontlit/text-editor";
import { TextRenderer } from "@frontlit/text-editor/renderer";
import { ArrowLeft, ArrowRight, Check, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  DownloadProductAction,
  hasAvailableFile,
} from "@/components/download-product-action";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import {
  CourseViewerShell,
  courseViewerPath,
} from "@/components/layout/course-viewer-shell";
import {
  type CourseViewerProduct,
  courseViewerEntryPointFromParam,
  courseViewerExitHref,
  courseViewerHref,
} from "@/components/layout/course-viewer-sidebar";
import {
  type LearnerLesson,
  LessonContent,
  LessonMediaContent,
} from "@/components/lesson-viewer";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  LearnerButton as Button,
  LearnerBadge,
  LearnerCard,
  LearnerCardContent,
  LearnerCardImage,
  LearnerHeader1,
  LearnerHeader2,
  LearnerHeader4,
  LearnerLink,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerText2,
} from "@/components/themed-page-builder";
import { usePriceText } from "@/components/use-price-text";
import {
  communityAccessNote,
  communityAccessTextFor,
  communityPlansIncludingProduct,
} from "@/lib/community-plans";
import { lessonForwardHref, overviewLesson } from "@/lib/course-viewer-nav";
import { checkoutRefusal, useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestLessonCompletion, tracksLessonCompletion } from "@/lib/lesson-completion";
import { lessonLockState } from "@/lib/lesson-lock";
import { lessonPageHasQuiz } from "@/lib/lesson-page";
import { formatPlanPrice } from "@/lib/price";
import { learnerHeaders } from "@/lib/school";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

type Learner = {
  id: string;
  email: string;
  name: string;
  schoolId: string;
};

type Plan = {
  id: string;
  name: string;
  description: string;
  kind: "free" | "one_time" | "subscription" | "installment";
  type: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  isDefault: boolean;
  /** Subscription plans: the free trial on offer, in days. */
  trialDays?: number | null;
};

type Product = CourseViewerProduct & {
  slug: string;
  description: string;
  enrolled: boolean;
  status: "draft" | "published";
  leadMagnet: boolean;
  certificate: boolean;
  featuredImage: MediaRef | null;
  plans: Plan[];
};

type CommunityPlanSummary = {
  name: string;
  includesAllProducts?: boolean;
  includedProducts?: string[];
};

/** Tells a visitor who doesn't have the course that a community plan also
 * unlocks it, with the way in. */
function CommunityAccessNote({ product }: { product: Product }) {
  const t = useTranslations("course");
  const tAll = useTranslations();
  const format = useFormatter();
  const schoolId = useSchoolId();
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [community, plans] = await Promise.all([
        fetch(publicApiPath(schoolId, "/communities/community"), {
          cache: "no-store",
        }).then((response) => (response.ok ? response.json() : null)),
        fetch(publicApiPath(schoolId, "/communities/community/plans"), {
          cache: "no-store",
        }).then((response) => (response.ok ? response.json() : null)),
      ]);
      if (!active || !community?.name) return;
      const items = (plans?.items ?? []) as CommunityPlanSummary[];
      setNote(
        communityAccessNote(
          community.name,
          communityPlansIncludingProduct(product.id, items),
          items,
          communityAccessTextFor(tAll, format),
        ),
      );
    })().catch(() => {
      // The course can still be bought on its own.
    });
    return () => {
      active = false;
    };
  }, [product, schoolId]);

  if (!note) return null;
  return (
    <LearnerText2 className="text-muted-foreground">
      {note} <LearnerLink href="/join">{t("joinCommunity")}</LearnerLink>
    </LearnerText2>
  );
}

function hasLessonContent(lesson: LearnerLesson): boolean {
  return Boolean(
    lesson.mediaId || (lesson.content && Object.keys(lesson.content).length > 0),
  );
}

function parseProductDescription(value: string): TextEditorContent | null {
  try {
    const parsed = JSON.parse(value) as TextEditorContent;
    if (parsed.type === "doc" && Array.isArray(parsed.content)) {
      return parsed;
    }
  } catch {
    // Descriptions created before rich-text support are plain strings.
  }
  return null;
}

function ProductDescription({
  value,
  content,
}: {
  value: string;
  content: TextEditorContent | null;
}) {
  const theme = useSchoolThemeStyle();
  const labels = useTextEditorLabels();
  if (!value) return null;
  if (content) {
    return (
      <TextRenderer
        json={content}
        theme={theme}
        labels={labels}
        className="lesson-rich-text"
      />
    );
  }
  return (
    <LearnerText2 className="whitespace-pre-wrap text-muted-foreground">
      {value}
    </LearnerText2>
  );
}

function useFormatPlan() {
  const text = usePriceText();
  return (plan: Plan) => formatPlanPrice(plan, { wholeAmounts: true, text });
}

function AccessActions({
  productId,
  plans,
  onError,
  selectedPlanId: controlledSelectedPlanId,
  onSelectedPlanIdChange,
}: {
  productId: string;
  plans: Plan[];
  onError: (message: string) => void;
  selectedPlanId?: string | null;
  onSelectedPlanIdChange?: (planId: string) => void;
}) {
  const t = useTranslations("course");
  const errorText = useLearnerErrorMessage();
  const formatPlan = useFormatPlan();
  const schoolId = useSchoolId();
  const [internalSelectedPlanId, setInternalSelectedPlanId] = useState<string | null>(
    null,
  );
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const selectedPlanId = controlledSelectedPlanId ?? internalSelectedPlanId;
  const selectedPlan =
    plans.find((plan) => plan.id === selectedPlanId) ??
    plans.find((plan) => plan.isDefault) ??
    plans[0];

  async function checkout() {
    if (!selectedPlan) return;
    setBusyPlanId(selectedPlan.id);
    onError("");
    try {
      const response = await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
        method: "POST",
        credentials: "include",
        headers: learnerHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ productId, planId: selectedPlan.id }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          window.location.assign(
            `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
          );
          return;
        }
        onError(
          errorText(
            checkoutRefusal(
              response.status,
              await response.json().catch(() => null),
              t("access.checkoutFailed"),
            ),
          ),
        );
        return;
      }
      const body = (await response.json()) as { id?: string };
      if (!body.id) {
        onError(t("access.checkoutSessionFailed"));
        return;
      }
      window.location.assign(`/checkout?session=${encodeURIComponent(body.id)}`);
    } catch {
      onError(t("access.checkoutFailed"));
    } finally {
      setBusyPlanId(null);
    }
  }

  if (!selectedPlan) {
    return (
      <LearnerText2 className="text-muted-foreground">
        {t("access.notAvailable")}
      </LearnerText2>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {plans.length > 1 ? (
        <LearnerSelect
          aria-label={t("access.choosePlan")}
          value={selectedPlan.id}
          onValueChange={(planId) => {
            onSelectedPlanIdChange?.(planId);
            if (!onSelectedPlanIdChange) setInternalSelectedPlanId(planId);
          }}
        >
          <LearnerSelectTrigger>
            <LearnerSelectValue placeholder={t("access.choosePlan")} />
          </LearnerSelectTrigger>
          <LearnerSelectContent>
            {plans.map((plan) => (
              <LearnerSelectItem key={plan.id} value={plan.id}>
                {t("access.planOption", { name: plan.name, price: formatPlan(plan) })}
              </LearnerSelectItem>
            ))}
          </LearnerSelectContent>
        </LearnerSelect>
      ) : null}
      <Button
        type="button"
        disabled={busyPlanId !== null}
        onClick={() => void checkout()}
      >
        {busyPlanId ? t("access.pleaseWait") : t("access.buyNow")}
      </Button>
    </div>
  );
}

function CourseOverview({
  product,
  productSlug,
  previewToken,
  actionError,
  onError,
}: {
  product: Product;
  productSlug: string;
  previewToken: string | null;
  actionError: string | null;
  onError: (message: string) => void;
}) {
  const t = useTranslations("course");
  const formatPlan = useFormatPlan();
  const searchParams = useSearchParams();
  const entryPoint = courseViewerEntryPointFromParam(searchParams.get("from"));
  const target = overviewLesson(product.lessons, hasLessonContent);
  const description = parseProductDescription(product.description);
  const defaultPlan = product.plans.find((plan) => plan.isDefault) ?? product.plans[0];
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const selectedPlan =
    product.plans.find((plan) => plan.id === selectedPlanId) ?? defaultPlan;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <header className="flex flex-col gap-2">
        <LearnerHeader1 className="md:text-5xl">{product.title}</LearnerHeader1>
      </header>

      {!product.enrolled && !previewToken ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          {defaultPlan ? (
            <LearnerHeader4>
              {selectedPlan ? formatPlan(selectedPlan) : null}
            </LearnerHeader4>
          ) : null}
          <AccessActions
            productId={product.id}
            plans={product.plans}
            onError={onError}
            selectedPlanId={selectedPlanId}
            onSelectedPlanIdChange={setSelectedPlanId}
          />
        </div>
      ) : null}
      {!product.enrolled && !previewToken ? (
        <CommunityAccessNote product={product} />
      ) : null}

      {product.featuredImage ? (
        <div className="flex justify-center">
          <LearnerCardImage
            src={product.featuredImage.thumbnailUrl ?? product.featuredImage.url}
            alt={product.featuredImage.alt || product.title}
            loading="eager"
            sizes="(max-width: 768px) 100vw, 768px"
            className="max-h-[32rem] object-contain"
          />
        </div>
      ) : null}

      <ProductDescription value={product.description} content={description} />

      {product.kind === "download" && product.enrolled && !previewToken ? (
        <div className="flex flex-col items-start gap-2">
          <LearnerText2 className="text-muted-foreground">
            {t("overview.downloadOwned")}
          </LearnerText2>
          {hasAvailableFile(product.lessons) ? (
            <DownloadProductAction productId={product.id} />
          ) : null}
        </div>
      ) : null}

      {(product.enrolled || previewToken) &&
      product.kind !== "download" &&
      !target ? (
        <LearnerText2 className="text-muted-foreground">
          {t("overview.noLessonsYet")}
        </LearnerText2>
      ) : null}

      {(product.enrolled || previewToken) &&
      target &&
      (product.kind !== "download" || target.open) ? (
        <div className="flex justify-end">
          <Link
            href={courseViewerHref(
              courseViewerPath(productSlug, product.id, target.lesson.id),
              previewToken,
              entryPoint,
            )}
          >
            <Button type="button">
              {target.open
                ? product.enrolled
                  ? t("overview.continueLearning")
                  : t("overview.startLearning")
                : t("overview.viewCourse")}
            </Button>
          </Link>
        </div>
      ) : null}

      {previewToken && !product.enrolled ? (
        <LearnerBadge variant="secondary" className="w-fit">
          {t("overview.previewMode")}
        </LearnerBadge>
      ) : null}

      {actionError ? (
        <LearnerText2 role="alert" className="text-destructive">
          {actionError}
        </LearnerText2>
      ) : null}
    </main>
  );
}

function LessonPage({
  product,
  productSlug,
  lesson,
  learner,
  previewToken,
  completed,
  certificateId,
  onComplete,
  actionError,
  onError,
  onQuizChanged,
  onQuizPassed,
}: {
  product: Product;
  productSlug: string;
  lesson: LearnerLesson;
  learner: Learner | null;
  previewToken: string | null;
  completed: boolean;
  certificateId: string | null;
  onComplete: () => void;
  actionError: string | null;
  onError: (message: string) => void;
  onQuizChanged: () => void;
  onQuizPassed: () => void;
}) {
  const t = useTranslations("course");
  const format = useFormatter();
  const searchParams = useSearchParams();
  const entryPoint = courseViewerEntryPointFromParam(searchParams.get("from"));
  const hasContent = hasLessonContent(lesson);
  const lockState = lessonLockState({
    preview: Boolean(previewToken),
    enrolled: product.enrolled,
    requiresEnrollment: lesson.requiresEnrollment,
    isQuiz: lessonPageHasQuiz(lesson.content),
    hasContent,
    availableAt: lesson.availableAt ?? null,
  });
  const locked = lockState !== "unlocked";
  const lessonIndex = product.lessons.findIndex((item) => item.id === lesson.id);
  const previousLesson = lessonIndex > 0 ? product.lessons[lessonIndex - 1] : null;
  const nextLesson =
    lessonIndex >= 0 && lessonIndex < product.lessons.length - 1
      ? product.lessons[lessonIndex + 1]
      : null;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-20">
      <LearnerCard>
        <LearnerCardContent className="grid gap-6">
          <LearnerHeader1>{lesson.title}</LearnerHeader1>
          {product.kind === "download" &&
          product.enrolled &&
          !previewToken &&
          hasAvailableFile(product.lessons) ? (
            <DownloadProductAction productId={product.id} />
          ) : null}
          {locked ? (
            <div className="flex flex-col items-start gap-4 py-12">
              {lockState === "empty" ? null : (
                <LockKeyhole className="size-8 text-muted-foreground" />
              )}
              <LearnerHeader2>
                {lockState === "empty"
                  ? t("lesson.nothingHereYet")
                  : t("lesson.contentLocked")}
              </LearnerHeader2>
              <LearnerText2 className="text-muted-foreground">
                {lockState === "dripped" && lesson.availableAt
                  ? t("lesson.unlocksOn", {
                      date: format.dateTime(new Date(lesson.availableAt), {
                        dateStyle: "medium",
                        timeStyle: "short",
                      }),
                    })
                  : lockState === "empty"
                    ? t("lesson.noContentYet")
                    : t("lesson.notEnrolled")}
              </LearnerText2>
              {!product.enrolled && !previewToken ? (
                <AccessActions
                  productId={product.id}
                  plans={product.plans}
                  onError={onError}
                />
              ) : null}
            </div>
          ) : lesson.mediaId ? (
            <LessonMediaContent
              productId={product.id}
              lesson={lesson}
              previewToken={previewToken}
            />
          ) : lesson.content ? (
            <LessonContent
              content={lesson.content}
              lessonId={lesson.id}
              lessonTitle={lesson.title}
              productId={product.id}
              previewToken={previewToken}
              onQuizChanged={onQuizChanged}
              onQuizPassed={onQuizPassed}
            />
          ) : (
            <LearnerText2 className="text-muted-foreground">
              {t("lesson.enrollToView")}
            </LearnerText2>
          )}

          {!previewToken &&
          learner &&
          product.enrolled &&
          hasContent &&
          tracksLessonCompletion(product.kind) ? (
            <div className="flex flex-wrap items-center gap-3 border-t pt-5">
              {completed ? (
                <Button type="button" variant="secondary" disabled>
                  <Check className="size-4" /> {t("lesson.completed")}
                </Button>
              ) : (
                <Button type="button" onClick={onComplete}>
                  {t("lesson.markComplete")}
                </Button>
              )}
              {certificateId ? (
                <Link
                  className="text-sm font-medium text-primary hover:underline"
                  href={`/certificates/${encodeURIComponent(certificateId)}`}
                >
                  {t("lesson.viewCertificate")}
                </Link>
              ) : null}
            </div>
          ) : null}
          {actionError ? (
            <LearnerText2 role="alert" className="text-destructive">
              {actionError}
            </LearnerText2>
          ) : null}

          <nav
            className="flex justify-end gap-2 border-t pt-5"
            aria-label={t("lesson.navigation")}
          >
            <Link
              href={courseViewerHref(
                previousLesson
                  ? courseViewerPath(productSlug, product.id, previousLesson.id)
                  : courseViewerPath(productSlug, product.id),
                previewToken,
                entryPoint,
              )}
            >
              <Button type="button" variant="outline" size="sm">
                <ArrowLeft className="size-4" />
                <LearnerText2 component="span" className="hidden sm:inline">
                  {previousLesson ? t("lesson.previous") : t("lesson.overview")}
                </LearnerText2>
              </Button>
            </Link>
            <Link
              href={lessonForwardHref({
                productSlug,
                productId: product.id,
                nextLessonId: nextLesson?.id ?? null,
                previewToken,
                entryPoint,
              })}
            >
              <Button type="button" variant="outline" size="sm">
                <LearnerText2 component="span" className="hidden sm:inline">
                  {nextLesson ? t("lesson.next") : t("lesson.finish")}
                </LearnerText2>
                <ArrowRight className="size-4" />
              </Button>
            </Link>
          </nav>
        </LearnerCardContent>
      </LearnerCard>
    </main>
  );
}

export function PublicCourseViewer({
  productSlug,
  productId,
  lessonId,
}: {
  productSlug: string;
  productId: string;
  lessonId?: string;
}) {
  const t = useTranslations("course");
  const router = useRouter();
  const schoolId = useSchoolId();
  const searchParams = useSearchParams();
  const entryPoint = courseViewerEntryPointFromParam(searchParams.get("from"));
  const [product, setProduct] = useState<Product | null>(null);
  const [learner, setLearner] = useState<Learner | null>(null);
  const [previewToken, setPreviewToken] = useState<string | null>(null);
  const [previewChecked, setPreviewChecked] = useState(false);
  const [completedLessonIds, setCompletedLessonIds] = useState<Set<string>>(new Set());
  const [certificateId, setCertificateId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Bumped to load the product again, e.g. when a lesson's quiz changed.
  const [reloads, setReloads] = useState(0);
  const reloadProduct = useCallback(() => setReloads((count) => count + 1), []);
  const clearActionError = useCallback(() => setActionError(null), []);

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const token =
      new URLSearchParams(window.location.search).get("preview") ?? hash.get("preview");
    setPreviewToken(token?.trim() ? token : null);
    setPreviewChecked(true);
  }, []);

  useEffect(() => {
    if (!previewChecked || previewToken) return;
    let active = true;
    void fetch("/api/v1/learner/me", {
      credentials: "include",
      cache: "no-store",
      headers: learnerHeaders(),
    })
      .then(async (response) => {
        if (!active || !response.ok) return;
        setLearner((await response.json()) as Learner);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [previewChecked, previewToken]);

  useEffect(() => {
    if (!previewChecked) return;
    let active = true;
    // A reload keeps the lesson on screen; only the first load shows the loader.
    if (reloads === 0) setLoading(true);
    setError(null);
    const endpoint = previewToken
      ? `/api/v1/preview/products/${encodeURIComponent(productId)}`
      : publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}`);
    void Promise.all([
      fetch(endpoint, {
        credentials: "include",
        cache: "no-store",
        headers: learnerHeaders(
          previewToken ? { "x-preview-token": previewToken } : undefined,
        ),
      }),
      fetch(
        publicApiPath(schoolId, `/products/${encodeURIComponent(productId)}/plans`),
        {
          credentials: "include",
          cache: "no-store",
          headers: learnerHeaders(),
        },
      ),
    ])
      .then(async ([productResponse, plansResponse]) => {
        if (!active) return;
        if (!productResponse.ok) {
          setError(t("courseUnavailable"));
          return;
        }
        const loaded = (await productResponse.json()) as Product;
        if (loaded.slug !== productSlug) {
          setError(t("courseUnavailable"));
          return;
        }
        const plans = plansResponse.ok
          ? (((await plansResponse.json()) as { items?: Plan[] }).items ?? [])
          : [];
        setProduct({ ...loaded, plans });
      })
      .catch(() => {
        if (active) setError(t("courseLoadFailed"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [previewChecked, previewToken, productId, productSlug, reloads, schoolId, t]);

  useEffect(() => {
    if (!learner || previewToken) return;
    let active = true;
    void fetch(`/api/v1/learner/progress?productId=${encodeURIComponent(productId)}`, {
      credentials: "include",
      cache: "no-store",
      headers: learnerHeaders(),
    })
      .then(async (response) => {
        if (!active || !response.ok) return;
        const body = (await response.json()) as {
          items?: Array<{
            lessonId: string;
            completedAt: string | null;
          }>;
        };
        setCompletedLessonIds(
          new Set(
            (body.items ?? [])
              .filter((item) => item.completedAt)
              .map((item) => item.lessonId),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [learner, previewToken, productId]);

  useEffect(() => {
    // Downloads open on their overview, which has the download button.
    if (!product || lessonId || product.lessons.length === 0) return;
    if (product.kind === "download") return;
    const firstLesson = product.lessons[0];
    router.replace(
      courseViewerHref(
        courseViewerPath(productSlug, product.id, firstLesson.id),
        previewToken,
        entryPoint,
      ),
    );
  }, [entryPoint, lessonId, previewToken, product, productSlug, router]);

  const lesson = useMemo(
    () => product?.lessons.find((item) => item.id === lessonId) ?? null,
    [lessonId, product],
  );

  // The viewer stays mounted across lessons, so a lesson's error must not follow
  // the learner to the next one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on lesson change
  useEffect(() => {
    setActionError(null);
  }, [lessonId]);

  async function completeLesson() {
    if (!lesson) return;
    setActionError(null);
    const result = await requestLessonCompletion({
      lessonId: lesson.id,
      headers: learnerHeaders,
    });
    if (!result.ok) {
      setActionError(t(`completionErrors.${result.error}`));
      return;
    }
    setCompletedLessonIds((current) => new Set(current).add(lesson.id));
    setCertificateId(result.certificateId);
  }

  if (loading || !previewChecked) {
    return (
      <main className="p-8">
        <CourseLitLoading label={t("loadingCourse")} />
      </main>
    );
  }
  if (error || !product) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 p-8">
        <LearnerText2 role="alert" className="text-destructive">
          {error ?? t("courseUnavailable")}
        </LearnerText2>
        <Link
          href={courseViewerExitHref(productSlug, entryPoint)}
          className="font-medium text-primary hover:underline"
        >
          {t("backToProduct")}
        </Link>
      </main>
    );
  }
  if (lessonId && !lesson) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 p-8">
        <LearnerText2 role="alert" className="text-destructive">
          {t("lessonUnavailable")}
        </LearnerText2>
        <Link
          href={courseViewerHref(
            courseViewerPath(productSlug, product.id),
            previewToken,
            entryPoint,
          )}
          className="font-medium text-primary hover:underline"
        >
          {t("backToCourse")}
        </Link>
      </main>
    );
  }

  if (!lessonId && product.lessons.length > 0 && product.kind !== "download") {
    return (
      <main className="p-8">
        <CourseLitLoading label={t("loadingLesson")} />
      </main>
    );
  }

  return (
    <CourseViewerShell
      product={product}
      productSlug={productSlug}
      user={learner}
      previewToken={previewToken}
      completedLessonIds={completedLessonIds}
      currentLessonId={lessonId}
    >
      {lesson ? (
        <LessonPage
          key={lesson.id}
          product={product}
          productSlug={productSlug}
          lesson={lesson}
          learner={learner}
          previewToken={previewToken}
          completed={completedLessonIds.has(lesson.id)}
          certificateId={certificateId}
          onComplete={() => void completeLesson()}
          actionError={actionError}
          onError={setActionError}
          onQuizChanged={reloadProduct}
          onQuizPassed={clearActionError}
        />
      ) : (
        <CourseOverview
          product={product}
          productSlug={productSlug}
          previewToken={previewToken}
          actionError={actionError}
          onError={setActionError}
        />
      )}
    </CourseViewerShell>
  );
}
