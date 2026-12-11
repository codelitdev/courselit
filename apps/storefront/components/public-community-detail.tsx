"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestErrorFrom } from "@/lib/request-json";
import { formatPlanPrice } from "@/lib/price";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import type {
  communitySchema,
  publicCommunityPaymentPlanSchema,
} from "@courselit/api-contract";
import { formatMoney } from "@courselit/api-contract/money";
import { PlanUnlockList, yearlySavings } from "@courselit/page-blocks/plans";
import {
  Button,
  Caption,
  Header1,
  Header4,
  Text2,
} from "@frontlit/page-builder/primitives";
import { type TextEditorContent, TextRenderer } from "@frontlit/text-editor";
import { Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import { usePriceText } from "@/components/use-price-text";
import type { z } from "zod";
import { LearnerCard, LearnerCardImage } from "@/components/themed-page-builder";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { learnerHeaders } from "@/lib/school";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

type PublicCommunity = z.infer<typeof communitySchema>;
type CommunityPlan = z.infer<typeof publicCommunityPaymentPlanSchema>;

function richText(value: string): TextEditorContent | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { type?: unknown }).type === "doc" &&
      Array.isArray((parsed as { content?: unknown }).content)
    ) {
      return parsed as TextEditorContent;
    }
  } catch {
    // Older community descriptions are plain text.
  }
  return null;
}

export function PublicCommunityDetail({ communityId }: { communityId: string }) {
  const theme = useSchoolThemeStyle();
  const schoolId = useSchoolId();
  const t = useTranslations("catalog");
  const blocksText = useTranslations("blocks");
  const locale = useLocale();
  const errorText = useLearnerErrorMessage();
  const priceText = usePriceText();
  const textEditorLabels = useTextEditorLabels();
  const [community, setCommunity] = useState<PublicCommunity | null>(null);
  const [plans, setPlans] = useState<CommunityPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetch(publicApiPath(schoolId, `/communities/${encodeURIComponent(communityId)}`), {
        credentials: "include",
        cache: "no-store",
      }),
      fetch(publicApiPath(schoolId, `/communities/${encodeURIComponent(communityId)}/plans`), {
        credentials: "include",
        cache: "no-store",
      }),
    ])
      .then(async ([communityResponse, plansResponse]) => {
        if (!active) return;
        if (!communityResponse.ok) return;
        setCommunity((await communityResponse.json()) as PublicCommunity);
        if (plansResponse.ok) {
          const body = (await plansResponse.json()) as { items?: CommunityPlan[] };
          setPlans(body.items ?? []);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [communityId, schoolId]);

  if (loading) return <CourseLitLoading label={t("communityDetail.loading")} />;
  if (!community) {
    return <Text2 theme={theme}>{t("communityDetail.unavailable")}</Text2>;
  }

  const description = richText(community.description);
  const image = community.featuredImage;
  const selectedPlan =
    plans.find((plan) => plan.id === selectedPlanId) ??
    plans.find((plan) => plan.isDefault) ??
    plans[0];
  const selectedSaving = selectedPlan ? yearlySavings(plans).get(selectedPlan.id) : undefined;
  const currentCommunity = community;

  async function startCheckout() {
    if (!selectedPlan || checkoutBusy) return;
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const response = await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
        method: "POST",
        credentials: "include",
        headers: learnerHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          communityId: currentCommunity.id,
          planId: selectedPlan.id,
        }),
      });
      if (!response.ok) {
        throw requestErrorFrom(response.status, await response.json().catch(() => null));
      }
      const session = (await response.json()) as { id?: unknown };
      if (typeof session.id !== "string" || !session.id) {
        throw new Error(t("createCheckoutFailed"));
      }
      window.location.assign(`/checkout?session=${encodeURIComponent(session.id)}`);
    } catch (caught) {
      setCheckoutError(
        errorText(caught, t("startCheckoutFailed")),
      );
    } finally {
      setCheckoutBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-16">
      <section id="checkout" className="scroll-mt-24">
        <div className="grid items-center gap-10 md:grid-cols-2">
          {image ? (
            <LearnerCardImage
              theme={theme}
              src={image.thumbnailUrl ?? image.url}
              alt={image.alt || community.name}
              className="aspect-[4/3] w-full border object-cover"
            />
          ) : (
            <LearnerCard className="hidden aspect-[4/3] border-dashed bg-muted/30 p-0 md:block">
              <span aria-hidden />
            </LearnerCard>
          )}
          <div className="flex flex-col items-start gap-4">
            <Caption theme={theme}>{t("community")}</Caption>
            <Header1 theme={theme}>{community.name}</Header1>
            {description ? (
              <TextRenderer json={description} theme={theme} labels={textEditorLabels} />
            ) : community.description ? (
              <Text2 theme={theme}>{community.description}</Text2>
            ) : null}
            <Text2 theme={theme} className="flex items-center gap-1">
              <Users className="size-4" />{" "}
              {t("membersCount", { count: community.membersCount })}
            </Text2>
            {plans.length > 1 ? (
              <div className="flex flex-wrap gap-2">
                {plans.map((plan) => (
                  <Button
                    key={plan.id}
                    type="button"
                    theme={theme}
                    size="sm"
                    variant={selectedPlan?.id === plan.id ? "secondary" : "outline"}
                    onClick={() => setSelectedPlanId(plan.id)}
                  >
                    {plan.name}
                  </Button>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-4">
              {selectedPlan ? (
                <Header4 theme={theme}>
                  {formatPlanPrice(selectedPlan, { text: priceText })}
                </Header4>
              ) : null}
              <Button
                theme={theme}
                type="button"
                disabled={!selectedPlan || checkoutBusy}
                onClick={() => void startCheckout()}
              >
                {checkoutBusy ? t("pleaseWait") : t("communityDetail.join")}
              </Button>
            </div>
            {checkoutError ? (
              <Text2 theme={theme} className="text-destructive">
                {checkoutError}
              </Text2>
            ) : null}
            {selectedPlan && selectedSaving ? (
              <Caption theme={theme}>
                {blocksText("yearlySaving", {
                  amount: formatMoney(selectedSaving.amountMinor, selectedPlan.currency, {
                    compact: true,
                    locale,
                  }),
                  percent: selectedSaving.percent,
                })}
              </Caption>
            ) : null}
            {selectedPlan?.description ? (
              <Text2 theme={theme} className="max-w-md text-muted-foreground">
                {selectedPlan.description}
              </Text2>
            ) : null}
            {selectedPlan ? <PlanUnlockList plan={selectedPlan} theme={theme} /> : null}
          </div>
        </div>
      </section>
      <Link href="/communities" className="w-fit">
        <Text2 theme={theme} className="hover:underline">
          {t("communityDetail.allCommunities")}
        </Text2>
      </Link>
    </div>
  );
}
