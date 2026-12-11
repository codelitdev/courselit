"use client";

import { Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";
import { usePriceText } from "@/components/use-price-text";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { upgradePlansFor } from "@/lib/locked-spaces";
import { formatPlanPrice } from "@/lib/price";
import { requestErrorFrom } from "@/lib/request-json";
import { learnerHeaders } from "@/lib/school";

export type LockedSpace = {
  id: string;
  name: string;
  description: string;
  communityId: string;
  upgradePlanIds: string[];
};

type UpgradePlan = {
  id: string;
  name: string;
  type: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
};

/**
 * A space the member's plan doesn't open (issue #985): its name and
 * description, and a way to check out a plan that opens it. Its posts are
 * never loaded.
 */
export function LearnerLockedSpace({ space }: { space: LockedSpace }) {
  const t = useTranslations("dashboard.feed");
  const schoolId = useSchoolId();
  const priceText = usePriceText();
  const errorText = useLearnerErrorMessage();
  const [plans, setPlans] = useState<UpgradePlan[] | null>(null);
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setPlans(null);
    void fetch(
      publicApiPath(schoolId, `/communities/${encodeURIComponent(space.communityId)}/plans`),
      { credentials: "include", cache: "no-store" },
    )
      .then(async (response) => {
        const body = response.ok
          ? ((await response.json()) as { items?: UpgradePlan[] })
          : { items: [] };
        if (active) setPlans(upgradePlansFor(body.items ?? [], space.upgradePlanIds));
      })
      .catch(() => {
        if (active) setPlans([]);
      });
    return () => {
      active = false;
    };
  }, [schoolId, space.communityId, space.upgradePlanIds]);

  async function upgrade(plan: UpgradePlan) {
    if (busyPlanId) return;
    setBusyPlanId(plan.id);
    setError(null);
    try {
      const response = await fetch(publicApiPath(schoolId, "/checkout-sessions"), {
        method: "POST",
        credentials: "include",
        headers: learnerHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ communityId: space.communityId, planId: plan.id }),
      });
      if (!response.ok) {
        throw requestErrorFrom(response.status, await response.json().catch(() => null));
      }
      const session = (await response.json()) as { id?: unknown };
      if (typeof session.id !== "string" || !session.id) {
        throw new Error(t("lockedSpaceUpgradeFailed"));
      }
      window.location.assign(`/checkout?session=${encodeURIComponent(session.id)}`);
    } catch (caught) {
      setError(errorText(caught, t("lockedSpaceUpgradeFailed")));
      setBusyPlanId(null);
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-7">
      <LearnerCard>
        <LearnerCardContent className="grid justify-items-start gap-4">
          <LearnerBadge variant="secondary" className="gap-1">
            <Lock className="size-3" aria-hidden="true" />
            {t("lockedSpaceBadge")}
          </LearnerBadge>
          <LearnerHeader2>{space.name}</LearnerHeader2>
          {space.description ? <LearnerText2>{space.description}</LearnerText2> : null}
          <LearnerText2 className="text-muted-foreground">{t("lockedSpaceBody")}</LearnerText2>
          {plans === null ? (
            <LearnerText2
              className="flex items-center gap-2 text-muted-foreground"
              role="status"
            >
              <CourseLitLoadingIcon size={14} />
              {t("lockedSpaceLoadingPlans")}
            </LearnerText2>
          ) : plans.length === 0 ? (
            <LearnerText2 className="text-muted-foreground">
              {t("lockedSpaceNoPlans")}
            </LearnerText2>
          ) : (
            <div className="flex flex-wrap gap-3">
              {plans.map((plan) => (
                <LearnerButton
                  key={plan.id}
                  type="button"
                  disabled={Boolean(busyPlanId)}
                  onClick={() => void upgrade(plan)}
                >
                  {busyPlanId === plan.id ? (
                    <CourseLitLoadingIcon size={14} />
                  ) : (
                    <Lock className="size-4" aria-hidden="true" />
                  )}
                  {t("lockedSpaceUpgrade", { plan: plan.name })}
                  {" · "}
                  {formatPlanPrice(plan, { text: priceText })}
                </LearnerButton>
              ))}
            </div>
          )}
          {error ? (
            <LearnerText2 className="text-destructive" role="alert">
              {error}
            </LearnerText2>
          ) : null}
        </LearnerCardContent>
      </LearnerCard>
    </div>
  );
}
