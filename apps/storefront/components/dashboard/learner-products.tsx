"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import type { certificateSchema, learnerProductSchema } from "@courselit/api-contract";
import { BadgeCheck, BookOpen, Download } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { productCardAnchor } from "@/lib/purchase-actions";
import { requestJson } from "@/components/communities/learner-community";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { courseViewerHref } from "@/components/layout/course-viewer-sidebar";
import { ImagePlaceholder } from "@/components/image-placeholder";
import {
  LearnerAlertDialog,
  LearnerAlertDialogAction,
  LearnerAlertDialogCancel,
  LearnerAlertDialogContent,
  LearnerAlertDialogDescription,
  LearnerAlertDialogFooter,
  LearnerAlertDialogHeader,
  LearnerAlertDialogTitle,
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerCardImage,
  LearnerHeader1,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";

type LearnerProduct = z.infer<typeof learnerProductSchema>;
type Certificate = z.infer<typeof certificateSchema>;

// Product descriptions are stored as rich-text documents; the card shows a
// short plain-text excerpt.
function descriptionText(value: string | null | undefined): string {
  if (!value) return "";
  let document: unknown;
  try {
    document = JSON.parse(value);
  } catch {
    return value;
  }
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const { text, content } = node as { text?: unknown; content?: unknown };
    if (typeof text === "string") parts.push(text);
    if (Array.isArray(content)) {
      for (const child of content) walk(child);
      parts.push(" ");
    }
  };
  walk(document);
  return parts.join("").replace(/\s+/g, " ").trim();
}

type ProductSubscription = NonNullable<LearnerProduct["subscription"]>;

/** A long date ("4 March 2027") in the school's language. */
function useLongDate() {
  const format = useFormatter();
  return (value: string) =>
    format.dateTime(new Date(value), { day: "numeric", month: "long", year: "numeric" });
}

/**
 * The card's one-line summary of a subscription, as a message key under
 * `dashboard.subscription` with its values. Dates stay ISO strings for the
 * caller to format. A free trial that still gives access names its end, not
 * a renewal, so the learner doesn't read it as already paying.
 */
export function subscriptionSummaryMessage(subscription: ProductSubscription):
  | { key: string; date?: string; paid?: number; count?: number } {
  if (subscription.planKind === "installment") {
    if (subscription.status === "completed") return { key: "installmentsPaidInFull" };
    const values = {
      paid: subscription.installmentsPaid ?? 0,
      count: subscription.installmentCount ?? 0,
    };
    return subscription.status === "past_due"
      ? { key: "installmentsPaidOverdue", ...values }
      : { key: "installmentsPaid", ...values };
  }
  switch (subscription.status) {
    case "active":
      if (subscription.trialing && subscription.trialEndsAt) {
        return { key: "trialEnds", date: subscription.trialEndsAt };
      }
      return subscription.currentPeriodEnd
        ? { key: "activeRenews", date: subscription.currentPeriodEnd }
        : { key: "active" };
    case "cancelling":
      return subscription.accessUntil
        ? { key: "cancellingUntil", date: subscription.accessUntil }
        : { key: "cancelling" };
    case "past_due":
      return { key: "pastDue" };
    default:
      return { key: "ended" };
  }
}

/**
 * The cancel dialog's body as a message key under `dashboard.subscription`.
 * During a free trial nothing has been charged yet, so it says the trial
 * runs to its end rather than "won't be charged again".
 */
export function cancelConfirmMessage(subscription: ProductSubscription): {
  key: "confirmBodyTrial" | "confirmBodyUntil" | "confirmBody";
  date?: string;
} {
  if (subscription.trialing && subscription.trialEndsAt) {
    return { key: "confirmBodyTrial", date: subscription.trialEndsAt };
  }
  return subscription.currentPeriodEnd
    ? { key: "confirmBodyUntil", date: subscription.currentPeriodEnd }
    : { key: "confirmBody" };
}

function useSubscriptionSummary() {
  const t = useTranslations("dashboard.subscription");
  const formatDate = useLongDate();
  return (subscription: ProductSubscription): string => {
    const { key, date, ...values } = subscriptionSummaryMessage(subscription);
    return t(key as Parameters<typeof t>[0], {
      ...values,
      ...(date ? { date: formatDate(date) } : {}),
    });
  };
}

function ProductSubscriptionDetails({
  product,
  onChange,
}: {
  product: LearnerProduct;
  onChange: (subscription: ProductSubscription) => void;
}) {
  const t = useTranslations("dashboard.subscription");
  const errorText = useLearnerErrorMessage();
  const formatDate = useLongDate();
  const subscriptionSummary = useSubscriptionSummary();
  const subscription = product.subscription;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!subscription) return null;

  async function cancel() {
    setCancelling(true);
    setError(null);
    try {
      onChange(
        await requestJson<ProductSubscription>(
          `/api/v1/learner/products/${encodeURIComponent(product.id)}/subscription/cancel`,
          { method: "POST", body: JSON.stringify({}) },
        ),
      );
    } catch (caught) {
      setError(
        errorText(caught, t("cancelError")),
      );
    } finally {
      setCancelling(false);
    }
  }

  return (
    <LearnerCardContent className="grid gap-3 pt-0">
        <LearnerText2 className="text-muted-foreground">
          {subscriptionSummary(subscription)}
        </LearnerText2>
        {subscription.planKind === "installment" && subscription.status !== "completed" ? (
          <LearnerText2 className="text-muted-foreground">
            {t("installmentNote")}
          </LearnerText2>
        ) : null}
        {subscription.learnerCanCancel ? (
          <div>
            <LearnerButton
              variant="outline"
              size="sm"
              disabled={cancelling}
              onClick={() => setConfirmOpen(true)}
            >
              {cancelling ? t("cancellingButton") : t("cancel")}
            </LearnerButton>
          </div>
        ) : null}
        {error ? (
          <LearnerText2 className="text-destructive" role="alert">
            {error}
          </LearnerText2>
        ) : null}
      <LearnerAlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <LearnerAlertDialogContent>
          <LearnerAlertDialogHeader>
            <LearnerAlertDialogTitle>{t("confirmTitle")}</LearnerAlertDialogTitle>
            <LearnerAlertDialogDescription>
              {(() => {
                const { key, date } = cancelConfirmMessage(subscription);
                return t(key, {
                  product: product.title,
                  ...(date ? { date: formatDate(date) } : {}),
                });
              })()}
            </LearnerAlertDialogDescription>
          </LearnerAlertDialogHeader>
          <LearnerAlertDialogFooter>
            <LearnerButton asChild variant="outline">
              <LearnerAlertDialogCancel>{t("keep")}</LearnerAlertDialogCancel>
            </LearnerButton>
            <LearnerButton asChild variant="destructive" disabled={cancelling}>
              <LearnerAlertDialogAction
                onClick={() => {
                  setConfirmOpen(false);
                  void cancel();
                }}
              >
                {t("cancel")}
              </LearnerAlertDialogAction>
            </LearnerButton>
          </LearnerAlertDialogFooter>
        </LearnerAlertDialogContent>
      </LearnerAlertDialog>
    </LearnerCardContent>
  );
}

function LearnerProductCard({
  product,
  onSubscriptionChange,
}: {
  product: LearnerProduct;
  onSubscriptionChange: (subscription: ProductSubscription) => void;
}) {
  const t = useTranslations("dashboard.products");
  const format = useFormatter();
  const TypeIcon = product.kind === "course" ? BookOpen : Download;
  const description = descriptionText(product.description);
  const progressPercent =
    product.totalLessons > 0
      ? Math.round((product.completedLessonsCount / product.totalLessons) * 100)
      : 0;

  // The card holds the subscription's cancel button, which can't sit inside
  // a link, so only the image and details link to the course.
  return (
    <LearnerCard
      id={productCardAnchor(product.id)}
      isLink
      className="group scroll-mt-20 overflow-hidden transition-all duration-300 hover:-translate-y-1 hover:border-primary/60 hover:shadow-lg">
      <Link
        href={courseViewerHref(
          `/course/${encodeURIComponent(product.slug)}/${encodeURIComponent(product.id)}`,
          null,
          "dashboard",
        )}
        className="block"
      >
        {product.featuredImage ? (
          <LearnerCardImage
            src={product.featuredImage.thumbnailUrl ?? product.featuredImage.url}
            alt={product.featuredImage.alt || product.title}
            className="h-48 object-cover"
          />
        ) : (
          <ImagePlaceholder className="h-48 w-full" />
        )}
      <LearnerCardContent className="grid gap-3">
        <LearnerHeader2 className="truncate group-hover:text-primary">
          {product.title}
        </LearnerHeader2>
        <div className="flex items-center justify-between gap-3">
          <LearnerBadge className="inline-flex items-center gap-1">
            <TypeIcon className="mr-1 size-3.5" />
            {product.kind === "course" ? t("kindCourse") : t("kindDownload")}
          </LearnerBadge>
          {product.certificateId ? (
            <LearnerText2 component="span" className="inline-flex items-center text-muted-foreground">
              <BadgeCheck className="mr-1 size-4" />
              {t("certificate")}
            </LearnerText2>
          ) : null}
        </div>
        {description ? (
          <LearnerText2 className="line-clamp-2 text-muted-foreground">
            {description}
          </LearnerText2>
        ) : null}
        {product.kind === "course" && product.totalLessons > 0 ? (
          <div className="space-y-2 pt-1">
            <div
              className="h-1.5 overflow-hidden rounded-full bg-muted"
              aria-label={t("progressLabel", { progress: progressPercent / 100 })}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
            >
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <LearnerText2 className="flex justify-between gap-3 text-muted-foreground">
              <span>
                {t("lessonsCompleted", {
                  completed: product.completedLessonsCount,
                  total: product.totalLessons,
                })}
              </span>
              <span>{format.number(progressPercent / 100, { style: "percent" })}</span>
            </LearnerText2>
          </div>
        ) : null}
      </LearnerCardContent>
      </Link>
      <ProductSubscriptionDetails product={product} onChange={onSubscriptionChange} />
    </LearnerCard>
  );
}

export function LearnerProducts() {
  const t = useTranslations("dashboard.products");
  const format = useFormatter();
  const errorText = useLearnerErrorMessage();
  const [products, setProducts] = useState<LearnerProduct[]>([]);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      requestJson<{ items: LearnerProduct[] }>("/api/v1/learner/products"),
      requestJson<{ items: Certificate[] }>("/api/v1/learner/certificates"),
    ])
      .then(([productBody, certificateBody]) => {
        if (!active) return;
        setProducts(productBody.items);
        setCertificates(certificateBody.items);
      })
      .catch((caught) => {
        if (active) {
          setError(
            errorText(caught, t("loadError")),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  return (
    <div className="grid gap-7">
      <header className="flex items-start justify-between gap-4">
        <div>
          <LearnerText2 className="text-muted-foreground">{t("eyebrow")}</LearnerText2>
          <LearnerHeader1>{t("title")}</LearnerHeader1>
          <LearnerText2 className="mt-2 text-muted-foreground">{t("subtitle")}</LearnerText2>
        </div>
      </header>
      {error ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error}
        </LearnerText2>
      ) : null}
      {loading ? (
        <CourseLitLoading label={t("loading")} className="min-h-64" />
      ) : products.length === 0 ? (
        <LearnerCard>
          <LearnerCardContent className="grid gap-3">
          <LearnerHeader2>{t("emptyTitle")}</LearnerHeader2>
          <LearnerText2 className="text-muted-foreground">{t("emptyBody")}</LearnerText2>
          <Link href="/products" className="font-medium text-primary hover:underline">
            {t("browseProducts")}
          </Link>
          </LearnerCardContent>
        </LearnerCard>
      ) : (
        <section
          className="grid gap-6 md:grid-cols-2 lg:grid-cols-3"
          aria-label={t("listLabel")}
        >
          {products.map((product) => (
            <LearnerProductCard
              key={product.id}
              product={product}
              onSubscriptionChange={(subscription) =>
                setProducts((current) =>
                  current.map((item) =>
                    item.id === product.id ? { ...item, subscription } : item,
                  ),
                )
              }
            />
          ))}
        </section>
      )}
      <LearnerCard>
        <LearnerCardContent className="grid gap-4">
        <div>
          <LearnerText2 className="text-muted-foreground">{t("achievements")}</LearnerText2>
          <LearnerHeader2>{t("certificates")}</LearnerHeader2>
        </div>
        {certificates.length === 0 ? (
          <LearnerText2 className="text-muted-foreground">{t("noCertificates")}</LearnerText2>
        ) : (
          <ul className="grid gap-4">
            {certificates.map((certificate) => (
              <li key={certificate.id}>
                <Link
                  href={`/certificates/${encodeURIComponent(certificate.verificationId)}`}
                  className="font-medium text-primary hover:underline"
                >
                  {certificate.productTitle}
                </Link>
                <LearnerText2 className="text-muted-foreground">
                  {t("certificateIssued", {
                    date: format.dateTime(new Date(certificate.issuedAt), {
                      year: "numeric",
                      month: "numeric",
                      day: "numeric",
                    }),
                  })}
                </LearnerText2>
              </li>
            ))}
          </ul>
        )}
        </LearnerCardContent>
      </LearnerCard>
    </div>
  );
}
