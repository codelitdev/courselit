"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { formatPrice } from "@/lib/price";
import type { learnerPurchaseSchema } from "@courselit/api-contract";
import { formatMoney } from "@courselit/api-contract/money";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { LearnerAccountTabs } from "@/components/account/learner-account-tabs";
import {
  requestJson,
  useLearnerSession,
} from "@/components/communities/learner-community";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { usePriceText } from "@/components/use-price-text";
import { LearnerShell } from "@/components/layout/learner-shell";
import {
  cancellationNote,
  gotForFree,
  latestOfEachOrder,
  manageSubscriptionLink,
  partlyRefunded,
  purchaseGivesAccess,
  trialDate,
  trialEnded,
} from "@/lib/purchase-actions";
import {
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";

type Purchase = z.infer<typeof learnerPurchaseSchema>;

/** Message keys (`account.purchases.planKinds.*`) for each plan kind. */
const PLAN_KIND_KEYS = {
  free: "free",
  one_time: "oneTime",
  subscription: "subscription",
  installment: "installment",
} as const satisfies Record<Purchase["planKind"], string>;

function purchaseHref(purchase: Purchase) {
  if (purchase.resourceType === "community") return "/dashboard";
  return `/dashboard/courses/${encodeURIComponent(purchase.resourceId)}`;
}

function PurchaseCard({
  purchase,
  latestOfOrder,
}: {
  purchase: Purchase;
  latestOfOrder: boolean;
}) {
  const t = useTranslations("account.purchases");
  const format = useFormatter();
  const text = usePriceText();
  const manage = manageSubscriptionLink(purchase, {
    manageMembership: t("manageMembership"),
    manageSubscription: t("manageSubscription"),
  });
  const trial = purchase.status === "trialing";
  const ended = trialEnded(purchase);
  const note = latestOfOrder ? cancellationNote(purchase) : null;
  return (
    <LearnerCard>
      <LearnerCardContent className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          <LearnerHeader2 className="truncate">{purchase.title}</LearnerHeader2>
          <LearnerText2 className="text-muted-foreground">
            {t("planLine", {
              plan: purchase.planName,
              kind: t(`planKinds.${PLAN_KIND_KEYS[purchase.planKind]}`),
            })}
          </LearnerText2>
          {note ? (
            <LearnerText2 className="text-muted-foreground">
              {note.key === "cancelledUntil"
                ? t("cancelledUntil", {
                    date: format.dateTime(new Date(note.date), { dateStyle: "long" }),
                  })
                : t(note.key)}
            </LearnerText2>
          ) : trial && trialDate(purchase) ? (
            <LearnerText2 className="text-muted-foreground">
              {t(ended ? "trialEnded" : "trialEnds", {
                date: format.dateTime(new Date(trialDate(purchase)!), {
                  dateStyle: "long",
                }),
              })}
            </LearnerText2>
          ) : null}
          {purchase.items.length > 1 ? (
            <ul className="grid gap-0.5" aria-label={t("itemsLabel")}>
              {purchase.items.map((item) => (
                <li key={`${item.kind}-${item.title}`}>
                  <LearnerText2 component="span" className="text-muted-foreground">
                    {t(item.kind === "add_on" ? "addOnItemLine" : "itemLine", {
                      title: item.title,
                      // A discounted item reads $0.00, not "Free".
                      amount: formatMoney(
                        item.amountMinor - item.discountAmountMinor,
                        purchase.currency,
                        { locale: text.locale },
                      ),
                    })}
                  </LearnerText2>
                </li>
              ))}
            </ul>
          ) : null}
          <LearnerText2 className="text-muted-foreground">
            {t("dateAndOrder", {
              date: format.dateTime(new Date(purchase.purchasedAt), { dateStyle: "long" }),
              orderId: purchase.orderId,
            })}
          </LearnerText2>
        </div>
        <div className="flex flex-col items-end gap-2">
          {trial ? null : (
            <LearnerText2 className="font-semibold">
              {formatPrice(purchase.amountMinor, purchase.currency, { text })}
            </LearnerText2>
          )}
          {partlyRefunded(purchase) ? (
            <LearnerText2 className="text-muted-foreground">
              {t("refundedAmount", {
                amount: formatPrice(purchase.refundedAmountMinor, purchase.currency, { text }),
              })}
            </LearnerText2>
          ) : null}
          <LearnerBadge
            variant={purchaseGivesAccess(purchase) ? "secondary" : "outline"}
          >
            {partlyRefunded(purchase)
              ? t("partlyRefunded")
              : ended
                ? t("trialEndedBadge")
                : gotForFree(purchase)
                  ? t("planKinds.free")
                  : t(`statuses.${purchase.status}`)}
          </LearnerBadge>
          {purchaseGivesAccess(purchase) ? (
            <LearnerButton asChild size="sm" variant="outline">
              <Link href={purchaseHref(purchase)}>
                {purchase.resourceType === "community"
                  ? t("goToCommunity")
                  : purchase.productKind === "download"
                    ? t("openDownload")
                    : t("openCourse")}
              </Link>
            </LearnerButton>
          ) : null}
          {manage ? (
            <LearnerButton asChild size="sm" variant="ghost">
              <Link href={manage.href}>{manage.label}</Link>
            </LearnerButton>
          ) : null}
        </div>
      </LearnerCardContent>
    </LearnerCard>
  );
}

/** The learner's payments and receipts at this school. */
export function LearnerPurchases() {
  const t = useTranslations("account");
  const errorText = useLearnerErrorMessage();
  const { learner, checking } = useLearnerSession("/dashboard/account/purchases");
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!learner) return;
    let active = true;
    void requestJson<{ items: Purchase[] }>("/api/v1/learner/purchases")
      .then((body) => {
        if (active) setPurchases(body.items);
      })
      .catch((caught) => {
        if (active) {
          setError(
            errorText(caught, t("purchases.loadError")),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [learner, t]);

  if (checking) {
    return (
      <LearnerShell user={null} loading headerTitle={t("shellTitle")}>
        <main className="flex min-h-[400px] items-center justify-center p-6">
          <CourseLitLoading label={t("purchases.loading")} />
        </main>
      </LearnerShell>
    );
  }
  if (!learner) return null;
  const latest = latestOfEachOrder(purchases);

  return (
    <LearnerShell user={learner} headerTitle={t("shellTitle")}>
      <main className="grid gap-7">
        <header>
          <LearnerHeader1>{t("purchases.title")}</LearnerHeader1>
          <LearnerText2 className="mt-2 text-muted-foreground">
            {t("purchases.subtitle")}
          </LearnerText2>
        </header>
        <LearnerAccountTabs />
        {error ? (
          <LearnerText2 className="text-destructive" role="alert">
            {error}
          </LearnerText2>
        ) : null}
        {loading ? (
          <CourseLitLoading label={t("purchases.loading")} />
        ) : purchases.length === 0 ? (
          <LearnerCard>
            <LearnerCardContent className="grid gap-3">
              <LearnerHeader2>{t("purchases.emptyTitle")}</LearnerHeader2>
              <LearnerText2 className="text-muted-foreground">
                {t("purchases.emptyBody")}
              </LearnerText2>
              <LearnerButton asChild variant="outline" className="w-fit">
                <Link href="/products">{t("purchases.browseProducts")}</Link>
              </LearnerButton>
            </LearnerCardContent>
          </LearnerCard>
        ) : (
          <section className="grid gap-4" aria-label={t("purchases.listLabel")}>
            {purchases.map((purchase) => (
              <PurchaseCard
                key={purchase.id}
                purchase={purchase}
                latestOfOrder={latest.has(purchase.id)}
              />
            ))}
          </section>
        )}
      </main>
    </LearnerShell>
  );
}
