"use client";

import type { MediaRef } from "@courselit/api-contract";
import type { CourseLitPlanLimits } from "@courselit/api-contract/courselit-plans";
import { COURSELIT_PERMISSIONS } from "@courselit/api-contract/team-permissions";
import { createLearnerTranslator, defaultContentName } from "@courselit/learner-i18n";
import {
  hasConfiguredPaymentProvider,
  type PaymentSettings,
} from "@/components/products/payment-plan-dialog";
import {
  type MediaUploadPurpose,
  uploadCourseLitMedia,
} from "@/lib/course-media-uploader";
import { planPriceErrorMessage } from "@/lib/plan-price";
import { retryAfterSeconds } from "@/lib/rate-limit";
import {
  type BillingInterval,
  type DesiredPlan,
  desiredPlan,
  isLeadMagnetOffer,
  type LessonKind,
  type OfferRefs,
  offerPublishable,
  offerTitle,
  type PlanId,
  planAction,
  type ServerStep,
  type UploadedFile,
  uploadedToMediaRef,
  type WizardData,
  wantsCourseLesson,
} from "./flow";

export class ApiError extends Error {
  status: number;
  reason: string | null;
  /** For a 429: how long to wait before trying again, in seconds. */
  retryAfterSeconds: number | null;
  /** For a 429: the limit that was reached, when the API names it. */
  limit: number | null;
  constructor(
    message: string,
    status: number,
    reason: string | null = null,
    retry: { retryAfterSeconds?: number | null; limit?: number | null } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.reason = reason;
    this.retryAfterSeconds = retry.retryAfterSeconds ?? null;
    this.limit = retry.limit ?? null;
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  schoolId?: string | null;
};

export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.schoolId) headers["x-school-id"] = options.schoolId;
  const response = await fetch(path, {
    method: options.method ?? "GET",
    credentials: "include",
    cache: "no-store",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      message?: string;
      details?: { reason?: string; retryAfterSeconds?: unknown; limit?: unknown };
    } | null;
    throw new ApiError(
      planPriceErrorMessage(data?.details) ??
        data?.message ??
        "Something went wrong. Please try again.",
      response.status,
      data?.details?.reason ?? null,
      {
        retryAfterSeconds: retryAfterSeconds(response, data),
        limit: typeof data?.details?.limit === "number" ? data.details.limit : null,
      },
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json().catch(() => undefined)) as T;
}

// -------------------------------------------------------------------- types

export type BillingCatalog = {
  catalogRevision: number | null;
  currency: string | null;
  checkoutAvailable: boolean;
  offers: Array<{
    catalogKey: string;
    plan: PlanId;
    interval: BillingInterval;
    currency: string;
    amountMinor: number;
    trialDays: number;
  }>;
  /** What each plan and a free trial allow here; `null` values are unlimited. */
  limits?: Record<PlanId | "trial", CourseLitPlanLimits> | null;
};

export type SchoolOnboarding = {
  status: "in_progress" | "complete";
  step: ServerStep;
  draft: Record<string, unknown>;
  checklistHidden: boolean;
  resumePromptHidden: boolean;
  checklist: Array<{ key: string; done: boolean }>;
  billing: {
    required: boolean;
    entitled: boolean;
    paid: boolean;
    trialEndsAt: string | null;
  };
  updatedAt: string;
};

export type CreatedSchool = {
  id: string;
  name: string;
  /** `pending_checkout` when the school waits for a CourseLit plan. */
  status?: string;
  subdomain: string;
  storefrontHost?: string | null;
  storefrontOrigin?: string | null;
};

export type SubdomainCheck = {
  subdomain: string;
  available: boolean;
  reason: "invalid" | "taken" | null;
  suggestions: string[];
};

export type AiConnection = {
  id: string;
  name: string;
  connectedAt: string;
  lastUsedAt: string | null;
};

// ---------------------------------------------------------------- operations

export const fetchBillingCatalog = () =>
  request<BillingCatalog>("/api/v1/billing/catalog");

export const checkSubdomain = (subdomain: string) =>
  request<SubdomainCheck>(
    `/api/v1/schools/subdomain-availability?subdomain=${encodeURIComponent(subdomain)}`,
  );

export const createSchool = (body: {
  name: string;
  subdomain: string;
  locale: string;
  currency: string;
}) => request<CreatedSchool>("/api/v1/schools", { method: "POST", body });

/** `active` once the school's site is up; null when the school isn't listed. */
export const getSchoolStatus = (schoolId: string): Promise<string | null> =>
  request<{ items?: Array<{ id: string; status?: string }> }>("/api/v1/schools").then(
    (body) => body.items?.find((item) => item.id === schoolId)?.status ?? null,
  );

export const selectSchool = (schoolId: string) =>
  request<void>("/api/school/select", { method: "POST", body: { schoolId } });

export const updateAccountName = (name: string) =>
  request<unknown>("/api/auth/update-user", { method: "POST", body: { name } });

export const getOnboarding = (schoolId: string) =>
  request<SchoolOnboarding>("/api/v1/school/onboarding", { schoolId });

export const patchOnboarding = (
  schoolId: string,
  body: {
    status?: "in_progress" | "complete";
    step?: ServerStep;
    draft?: Record<string, unknown>;
    markDone?: string[];
    resumePromptHidden?: boolean;
  },
) =>
  request<SchoolOnboarding>("/api/v1/school/onboarding", {
    method: "PATCH",
    schoolId,
    body,
  });

export const startBillingCheckout = (
  schoolId: string,
  body: { plan: PlanId; interval: BillingInterval; catalogRevision: number },
) =>
  request<{ checkoutUrl: string }>("/api/v1/school/billing/checkout", {
    method: "POST",
    schoolId,
    body,
  });

export const updateBranding = (
  schoolId: string,
  body: {
    title?: string | null;
    subtitle?: string | null;
    logo?: MediaRef | null;
    themeId?: string | null;
  },
) =>
  request<unknown>("/api/v1/school/website/branding", {
    method: "PATCH",
    schoolId,
    body,
  });

export const listAiConnections = () =>
  request<{ mcpUrl: string; items: AiConnection[] }>("/api/v1/ai-connections");

export const createSchoolApiKey = (schoolId: string, name: string) =>
  request<{ key: string }>("/api/v1/api-keys", {
    method: "POST",
    schoolId,
    body: { name, permissions: [...COURSELIT_PERMISSIONS] },
  });

export type ProductSummary = {
  id: string;
  kind: "course" | "download";
  status: "draft" | "published";
  slug: string;
  title: string;
  description: string;
  featuredImage: MediaRef | null;
  createdAt: string;
};

export const listProducts = (schoolId: string) =>
  request<{ items: ProductSummary[] }>("/api/v1/products?limit=50", { schoolId });

export type ProductDetail = ProductSummary & {
  sections: Array<{ id: string; title: string }>;
  lessons: Array<{ id: string; title: string; type: string; status: string }>;
};

export const getProduct = (schoolId: string, productId: string) =>
  request<ProductDetail>(`/api/v1/products/${encodeURIComponent(productId)}`, {
    schoolId,
  });

export type CommunitySummary = {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  enabled: boolean;
};

export const getCommunity = (schoolId: string) =>
  request<CommunitySummary>("/api/v1/community", { schoolId });

/** A short-lived owner preview of a draft course (as the product screen opens). */
export const createPreviewGrant = (schoolId: string, productId: string) =>
  request<{ token: string; expiresAt: string }>(
    `/api/v1/products/${encodeURIComponent(productId)}/preview`,
    { method: "POST", schoolId, body: { ttlSeconds: 900 } },
  );

/** Whether the school can take payments: a provider with its keys saved. */
export async function fetchPaymentsConnected(schoolId: string): Promise<boolean> {
  const settings = await request<PaymentSettings>("/api/v1/school/payment-settings", {
    schoolId,
  });
  return hasConfiguredPaymentProvider(settings);
}

/** Where the creator connects Stripe or Razorpay. */
export const PAYMENT_SETTINGS_PATH = "/settings/payment";

// ------------------------------------------------------------------- uploads

export type UploadTarget = {
  purpose: MediaUploadPurpose;
  accessPolicy: "public" | "private";
};

export const UPLOAD_TARGETS = {
  cover: { purpose: "product_artwork", accessPolicy: "public" },
  video: { purpose: "lesson_media", accessPolicy: "private" },
  file: { purpose: "downloadable_file", accessPolicy: "private" },
  logo: { purpose: "school_branding", accessPolicy: "public" },
} as const satisfies Record<string, UploadTarget>;

/** Cover and logo go through the image dialog, which enforces its own types. */
const ACCEPTED_TYPES: Partial<
  Record<keyof typeof UPLOAD_TARGETS, { types: string[]; hint: string }>
> = {
  video: { types: ["video/*"], hint: "Choose a video file." },
};

export function assertAcceptedFile(
  slot: keyof typeof UPLOAD_TARGETS,
  file: File,
): void {
  const rule = ACCEPTED_TYPES[slot];
  if (!rule) return;
  const ok = rule.types.some((type) =>
    type.endsWith("/*") ? file.type.startsWith(type.slice(0, -1)) : file.type === type,
  );
  if (!ok) throw new Error(`That file type isn't supported. ${rule.hint}`);
}

export function newUploadingFile(id: string, file: File): UploadedFile {
  return {
    id,
    name: file.name,
    size: file.size,
    mediaId: null,
    url: null,
    thumbnailUrl: null,
    mimeType: file.type || "application/octet-stream",
    status: "uploading",
    pct: 0,
  };
}

/** Uploads through the standard media pipeline; only real uploads enter the library. */
export async function uploadWizardFile(
  schoolId: string,
  target: UploadTarget,
  file: File,
  id: string,
  onProgress: (pct: number) => void,
): Promise<UploadedFile> {
  const media = await uploadCourseLitMedia(
    { schoolId, purpose: target.purpose, accessPolicy: target.accessPolicy },
    file,
    { fileName: file.name, mimeType: file.type || undefined },
    { onProgress },
  );
  return {
    id,
    name: media.fileName || file.name,
    size: media.byteSize || file.size,
    mediaId: media.id,
    url: media.url,
    thumbnailUrl: media.thumbnailUrl,
    mimeType: media.mimeType || file.type || "application/octet-stream",
    status: "done",
    pct: 100,
  };
}

// --------------------------------------------------------------- offer saving

type Plan = { id: string; isDefault: boolean; kind: string; status: string };

function textDoc(body: string): Record<string, unknown> {
  const paragraphs = body
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    type: "doc",
    content: paragraphs.map((paragraph) => ({
      type: "paragraph",
      // A single line break stays a line break for learners.
      content: paragraph
        .split("\n")
        .flatMap((line, index) => [
          ...(index > 0 ? [{ type: "hardBreak" }] : []),
          ...(line ? [{ type: "text", text: line }] : []),
        ]),
    })),
  };
}

/** The free plan, named in the school's language. */
export function freePlanBody(locale: string) {
  return {
    name: defaultContentName(locale, "freePlan"),
    description: "",
    type: "free",
    kind: "free",
  } as const;
}

async function ensureFreePlan(
  schoolId: string,
  scope: { kind: "product" | "community"; id: string },
  locale: string,
  refs: OfferRefs,
  emit: (refs: OfferRefs) => void,
) {
  if (refs.planId) return;
  const base =
    scope.kind === "product"
      ? `/api/v1/products/${encodeURIComponent(scope.id)}/plans`
      : `/api/v1/communities/${encodeURIComponent(scope.id)}/plans`;
  const plan = await request<Plan>(base, { method: "POST", schoolId, body: freePlanBody(locale) });
  if (!plan.isDefault) {
    await request(
      scope.kind === "product"
        ? `/api/v1/plans/${encodeURIComponent(plan.id)}/default`
        : `/api/v1/community-plans/${encodeURIComponent(plan.id)}/default`,
      { method: "POST", schoolId, body: {} },
    );
  }
  refs.planId = plan.id;
  emit({ ...refs });
}

/** The one-time plan of a paid offer, named in the school's language. */
export function paidPlanBody(
  locale: string,
  price: { amount: number; amountMinor: number },
) {
  return {
    name: createLearnerTranslator(locale).t("account.purchases.planKinds.oneTime"),
    description: "",
    type: "onetime",
    kind: "one_time",
    oneTimeAmount: price.amount,
    amountMinor: price.amountMinor,
  } as const;
}

function planPath(scope: "product" | "community", planId: string): string {
  return scope === "product"
    ? `/api/v1/plans/${encodeURIComponent(planId)}`
    : `/api/v1/community-plans/${encodeURIComponent(planId)}`;
}

function clearPlanRefs(refs: OfferRefs) {
  refs.planId = undefined;
  refs.planKind = undefined;
  refs.planAmountMinor = undefined;
  refs.planCurrency = undefined;
}

/**
 * Brings the offer's plan in line with the Price section: a free plan, a
 * one-time paid plan at the typed price (only once payments are connected),
 * or no plan, which keeps a paid offer hidden until it has a price.
 */
async function syncPlan(
  schoolId: string,
  scope: { kind: "product" | "community"; id: string },
  locale: string,
  desired: DesiredPlan,
  refs: OfferRefs,
  emit: (refs: OfferRefs) => void,
) {
  const action = planAction(refs, desired);
  if (action === "keep") return;
  if (action === "update" && refs.planId && desired.kind === "paid") {
    const { amount, amountMinor } = desired;
    await request(planPath(scope.kind, refs.planId), {
      method: "PATCH",
      schoolId,
      body: { kind: "one_time", type: "onetime", oneTimeAmount: amount, amountMinor },
    });
    refs.planAmountMinor = amountMinor;
    refs.planCurrency = desired.currency;
    emit({ ...refs });
    return;
  }
  if ((action === "archive" || action === "replace") && refs.planId) {
    await request(`${planPath(scope.kind, refs.planId)}/archive`, {
      method: "POST",
      schoolId,
      body: {},
    }).catch(() => undefined);
    clearPlanRefs(refs);
    emit({ ...refs });
  }
  if (desired.kind === "free") {
    await ensureFreePlan(schoolId, scope, locale, refs, emit);
    refs.planKind = "free";
    emit({ ...refs });
  } else if (desired.kind === "paid") {
    const base =
      scope.kind === "product"
        ? `/api/v1/products/${encodeURIComponent(scope.id)}/plans`
        : `/api/v1/communities/${encodeURIComponent(scope.id)}/plans`;
    const plan = await request<Plan>(base, {
      method: "POST",
      schoolId,
      body: paidPlanBody(locale, desired),
    });
    if (!plan.isDefault) {
      await request(`${planPath(scope.kind, plan.id)}/default`, {
        method: "POST",
        schoolId,
        body: {},
      });
    }
    refs.planId = plan.id;
    refs.planKind = "paid";
    refs.planAmountMinor = desired.amountMinor;
    refs.planCurrency = desired.currency;
    emit({ ...refs });
  }
}

async function ensureSection(
  schoolId: string,
  productId: string,
  title: string,
  refs: OfferRefs,
  emit: (refs: OfferRefs) => void,
): Promise<string> {
  if (refs.sectionId) return refs.sectionId;
  // A new download already has a first section (the API makes one for its
  // files); use it instead of adding a second, empty one beside it.
  const sections = await request<{ items?: Array<{ id: string }> }>(
    `/api/v1/products/${encodeURIComponent(productId)}/sections`,
    { schoolId },
  );
  const existing = sections.items?.[0]?.id;
  if (existing) {
    refs.sectionId = existing;
    emit({ ...refs });
    return existing;
  }
  const section = await request<{ id: string }>(
    `/api/v1/products/${encodeURIComponent(productId)}/sections`,
    { method: "POST", schoolId, body: { title } },
  );
  refs.sectionId = section.id;
  emit({ ...refs });
  return section.id;
}

/**
 * The first lesson's page: the text the creator wrote, or a Video block for
 * the uploaded video. Every lesson is a page; `lessonKind` is only what the
 * wizard asked for.
 */
export function courseLessonPage(
  lessonKind: LessonKind,
  lessonBody: string,
  videoMediaId: string | null,
): Record<string, unknown> {
  if (lessonKind === "video") {
    return {
      type: "doc",
      content: videoMediaId ? [{ type: "video", attrs: { media: videoMediaId } }] : [],
    };
  }
  return textDoc(lessonBody);
}

async function saveCourseLesson(
  schoolId: string,
  productId: string,
  data: WizardData,
  refs: OfferRefs,
  emit: (refs: OfferRefs) => void,
) {
  const { lessonKind, lessonTitle, lessonBody, video } = data.course;
  const wantsLesson = wantsCourseLesson(data);
  const title = lessonTitle.trim() || defaultContentName(data.locale, "firstLesson");

  if (refs.lessonId && (!wantsLesson || refs.lessonType !== lessonKind)) {
    await request(`/api/v1/lessons/${encodeURIComponent(refs.lessonId)}`, {
      method: "DELETE",
      schoolId,
    }).catch(() => undefined);
    refs.lessonId = undefined;
    refs.lessonType = undefined;
    refs.lessonContentVersion = undefined;
    emit({ ...refs });
  }
  if (!wantsLesson && !lessonTitle.trim()) return;

  const sectionId = await ensureSection(
    schoolId,
    productId,
    defaultContentName(data.locale, "gettingStarted"),
    refs,
    emit,
  );
  const body = {
    title,
    content: courseLessonPage(lessonKind, lessonBody, video?.mediaId ?? null),
    sectionId,
    status: wantsLesson ? ("published" as const) : ("draft" as const),
  };
  if (refs.lessonId) {
    const updated = await request<{ contentVersion: number }>(
      `/api/v1/lessons/${encodeURIComponent(refs.lessonId)}`,
      {
        method: "PATCH",
        schoolId,
        body: { ...body, expectedContentVersion: refs.lessonContentVersion ?? 1 },
      },
    );
    refs.lessonContentVersion = updated.contentVersion;
    emit({ ...refs });
    return;
  }
  const lesson = await request<{ id: string; contentVersion: number }>(
    `/api/v1/products/${encodeURIComponent(productId)}/lessons`,
    { method: "POST", schoolId, body: { ...body, type: "page" } },
  );
  refs.lessonId = lesson.id;
  refs.lessonType = lessonKind;
  refs.lessonContentVersion = lesson.contentVersion;
  emit({ ...refs });
}

async function saveDownloadFiles(
  schoolId: string,
  productId: string,
  data: WizardData,
  refs: OfferRefs,
  emit: (refs: OfferRefs) => void,
) {
  const lessons = { ...(refs.fileLessons ?? {}) };
  refs.fileLessons = lessons;
  const current = data.download.files.filter(
    (file) => file.status === "done" && file.mediaId,
  );
  const currentIds = new Set(current.map((file) => file.id));
  for (const [fileId, lessonId] of Object.entries(lessons)) {
    if (currentIds.has(fileId)) continue;
    await request(`/api/v1/lessons/${encodeURIComponent(lessonId)}`, {
      method: "DELETE",
      schoolId,
    }).catch(() => undefined);
    delete lessons[fileId];
    emit({ ...refs, fileLessons: { ...lessons } });
  }
  for (const file of current) {
    if (lessons[file.id]) continue;
    const sectionId = await ensureSection(schoolId, productId, "Files", refs, emit);
    const lesson = await request<{ id: string }>(
      `/api/v1/products/${encodeURIComponent(productId)}/lessons`,
      {
        method: "POST",
        schoolId,
        body: {
          title: file.name,
          type: "file",
          mediaId: file.mediaId,
          sectionId,
          status: "published",
        },
      },
    );
    lessons[file.id] = lesson.id;
    emit({ ...refs, fileLessons: { ...lessons } });
  }
}

/**
 * Creates or updates the first offer through the existing REST operations.
 * Re-running it updates what it created before, so Retry and re-saving are safe.
 * A Paid offer gets a one-time plan at its price once payments are connected;
 * without payments it is saved as a hidden draft: no plan, not published.
 * Returns the refs; `emit` receives them after each created object so a partial
 * failure never loses an id.
 */
export async function saveOffer(
  schoolId: string,
  data: WizardData,
  emit: (refs: OfferRefs) => void,
  options: { paymentsConnected: boolean } = { paymentsConnected: false },
): Promise<OfferRefs> {
  const refs: OfferRefs = {
    ...data.refs,
    fileLessons: { ...(data.refs.fileLessons ?? {}) },
  };
  const desired = desiredPlan(data, options.paymentsConnected);
  const leadMagnet = isLeadMagnetOffer(data);

  if (data.offer === "community") {
    const community = await getCommunity(schoolId);
    refs.communityId = community.id;
    await request(`/api/v1/communities/${encodeURIComponent(community.id)}`, {
      method: "PATCH",
      schoolId,
      body: {
        name: data.community.name.trim(),
        description: data.community.description.trim(),
        banner: data.community.welcome.trim(),
        autoAcceptMembers: data.community.join === "any",
        joiningReasonText:
          data.community.join === "request" ? data.community.question.trim() : "",
      },
    });
    emit({ ...refs });
    await syncPlan(
      schoolId,
      { kind: "community", id: community.id },
      data.locale,
      desired,
      refs,
      emit,
    );
    return refs;
  }

  if (data.offer === "course" || data.offer === "download") {
    const title = offerTitle(data);
    const description =
      data.offer === "course"
        ? data.course.description.trim()
        : data.download.description.trim();
    const kind = data.offer;
    let productId = refs.productId;
    if (!productId) {
      const product = await request<ProductSummary>("/api/v1/products", {
        method: "POST",
        schoolId,
        body: { kind, title, description },
      });
      productId = product.id;
      refs.productId = product.id;
      refs.productSlug = product.slug;
      emit({ ...refs });
    }
    const cover =
      data.offer === "course" && data.course.cover
        ? uploadedToMediaRef(data.course.cover)
        : null;
    const updated = await request<ProductSummary>(
      `/api/v1/products/${encodeURIComponent(productId)}`,
      {
        method: "PATCH",
        schoolId,
        body: {
          title,
          description,
          featuredImage: cover,
          // Turned on only after the plans are in line (below): the API wants
          // a lead magnet to have exactly one plan, a free one.
          ...(data.offer === "download" && !leadMagnet ? { leadMagnet: false } : {}),
        },
      },
    );
    refs.productSlug = updated?.slug ?? refs.productSlug;
    emit({ ...refs });

    if (data.offer === "course")
      await saveCourseLesson(schoolId, productId, data, refs, emit);
    else await saveDownloadFiles(schoolId, productId, data, refs, emit);

    await syncPlan(
      schoolId,
      { kind: "product", id: productId },
      data.locale,
      desired,
      refs,
      emit,
    );
    if (leadMagnet) {
      await request(`/api/v1/products/${encodeURIComponent(productId)}`, {
        method: "PATCH",
        schoolId,
        body: { leadMagnet: true },
      });
    }
    return refs;
  }
  return refs;
}

/**
 * "Going live": a free offer, or a paid one with its price, is published; a
 * paid offer without a price, a course without a live lesson, or a download
 * without files, stays a hidden draft. Returns whether it was published.
 */
export async function publishOffer(schoolId: string, data: WizardData): Promise<boolean> {
  if (!data.offer || !offerPublishable(data)) return false;
  if (data.offer === "community" && data.refs.communityId) {
    await request(`/api/v1/communities/${encodeURIComponent(data.refs.communityId)}`, {
      method: "PATCH",
      schoolId,
      body: { enabled: true },
    });
  } else if (data.refs.productId) {
    const productId = data.refs.productId;
    // A product made by the creator's assistant may have no plan yet; publishing needs one.
    const plans = await request<{ items?: Plan[] }>(
      `/api/v1/products/${encodeURIComponent(productId)}/plans`,
      { schoolId },
    ).catch(() => ({ items: undefined }));
    if (plans.items && !plans.items.some((plan) => plan.status === "active")) {
      await ensureFreePlan(
        schoolId,
        { kind: "product", id: productId },
        data.locale,
        {},
        () => undefined,
      );
    }
    try {
      await request(`/api/v1/products/${encodeURIComponent(productId)}`, {
        method: "PATCH",
        schoolId,
        body: { status: "published", privacy: "public" },
      });
    } catch (caught) {
      if (
        caught instanceof ApiError &&
        (caught.reason === "course_lessons_required" ||
          caught.reason === "download_files_required")
      ) {
        return false;
      }
      throw caught;
    }
  } else {
    return false;
  }
  return true;
}

export async function applyBranding(
  schoolId: string,
  data: WizardData,
  schoolName: string,
): Promise<void> {
  await updateBranding(schoolId, {
    title: schoolName,
    subtitle: data.brand.tagline.trim() || null,
    themeId: data.brand.themeId,
    logo: data.brand.logo ? uploadedToMediaRef(data.brand.logo) : null,
  });
}

/** Adopts a product the creator's AI assistant made as the first offer. */
export async function adoptProduct(
  schoolId: string,
  product: { id: string; slug: string },
  locale: string,
  refs: OfferRefs,
  emit: (refs: OfferRefs) => void,
): Promise<OfferRefs> {
  const next: OfferRefs = {
    ...refs,
    productId: product.id,
    productSlug: product.slug,
    sectionId: undefined,
    lessonId: undefined,
    lessonType: undefined,
    fileLessons: {},
    planId: undefined,
    planKind: undefined,
    planAmountMinor: undefined,
    planCurrency: undefined,
  };
  emit({ ...next });
  await ensureFreePlan(schoolId, { kind: "product", id: product.id }, locale, next, emit);
  next.planKind = "free";
  emit({ ...next });
  return next;
}
