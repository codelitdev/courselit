"use client";

import type { learnerCommunityMembershipSchema } from "@courselit/api-contract";
import { EllipsisVertical, LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import type { z } from "zod";
import { requestJson } from "@/lib/request-json";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  type CommunityWithViewerMembership,
  pendingCommunityName,
} from "@/lib/community-membership";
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
  LearnerDropdownMenu,
  LearnerDropdownMenuContent,
  LearnerDropdownMenuItem,
  LearnerDropdownMenuTrigger,
  LearnerText2,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import { LEARNER_ACCESS_CHANGED } from "@/lib/learner-access-events";

type LearnerCommunityMembership = z.infer<typeof learnerCommunityMembershipSchema>;


type CommunityTranslate = ReturnType<typeof useTranslations<"community">>;

/**
 * What happens when the learner leaves. Leaving cancels any running billing
 * at the payment provider and ends access straight away, with no grace period
 * for the rest of the billing cycle.
 */
export function leaveCommunityDescription(
  community: LearnerCommunityMembership,
  t: CommunityTranslate,
) {
  const values = { community: community.name };
  if (!community.billing) return t("membership.loseAccess", values);
  return community.billing.kind === "installment"
    ? t("membership.loseAccessInstallments", values)
    : t("membership.loseAccessSubscription", values);
}

/**
 * The school's community, shown at the top of the learner's feed with the
 * way out of it. A school has at most one community, so there is nothing to
 * list: a learner who is not a member sees nothing here.
 */
export function LearnerCommunityMembershipBar() {
  const t = useTranslations("community");
  const router = useRouter();
  const schoolId = useSchoolId();
  const [community, setCommunity] = useState<LearnerCommunityMembership | null>(null);
  // A learner who asked to join lands here straight after; say the request
  // is with the school instead of showing an empty feed with no explanation.
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let active = true;
    void requestJson<{ items: LearnerCommunityMembership[] }>(
      "/api/v1/learner/communities?limit=1",
    )
      .then(async (body) => {
        if (!active) return;
        const membership = body.items[0] ?? null;
        setCommunity(membership);
        if (membership) return;
        // The school's one community, looked up the way `/join` does.
        const detail = await requestJson<CommunityWithViewerMembership>(
          publicApiPath(schoolId, "/communities/community"),
        );
        if (active) setPendingName(pendingCommunityName(detail));
      })
      .catch(() => {
        // Without the membership there is nothing to leave; the feed still works.
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  if (!community) {
    if (!pendingName) return null;
    return (
      <LearnerText2 className="text-muted-foreground" role="status">
        {t("membership.pending", { community: pendingName })}
      </LearnerText2>
    );
  }

  async function leave(target: LearnerCommunityMembership) {
    setLeaving(true);
    try {
      await requestJson<{ left: boolean }>(
        `/api/v1/learner/communities/${encodeURIComponent(target.id)}/leave`,
        { method: "POST", body: JSON.stringify({}) },
      );
      setCommunity(null);
      toast.success(
        t(target.billing ? "membership.leftWithBilling" : "membership.left", {
          community: target.name,
        }),
      );
      // Spaces and posts this community unlocked are no longer available.
      router.refresh();
      window.dispatchEvent(new Event(LEARNER_ACCESS_CHANGED));
    } catch {
      toast.error(t("membership.leaveFailed", { community: target.name }));
    } finally {
      setLeaving(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <LearnerText2 component="span" className="min-w-0 truncate font-medium">
        {community.name}
      </LearnerText2>
      {community.membership?.role === "moderator" ? (
        <LearnerBadge variant="secondary">{t("membership.moderator")}</LearnerBadge>
      ) : null}
      {community.canLeave ? (
        <LearnerDropdownMenu>
          <LearnerDropdownMenuTrigger asChild>
            <LearnerButton
              type="button"
              variant="ghost"
              size="icon"
              className="ml-auto"
              disabled={leaving}
              aria-label={t("membership.options", { community: community.name })}
            >
              <EllipsisVertical />
            </LearnerButton>
          </LearnerDropdownMenuTrigger>
          <LearnerDropdownMenuContent align="end">
            <LearnerDropdownMenuItem onSelect={() => setConfirming(true)}>
              <LogOut />
              <LearnerText2 component="span">{t("membership.leave")}</LearnerText2>
            </LearnerDropdownMenuItem>
          </LearnerDropdownMenuContent>
        </LearnerDropdownMenu>
      ) : null}
      <LearnerAlertDialog open={confirming} onOpenChange={setConfirming}>
        <LearnerAlertDialogContent>
          <LearnerAlertDialogHeader>
            <LearnerAlertDialogTitle>
              {t("membership.confirmTitle", { community: community.name })}
            </LearnerAlertDialogTitle>
            <LearnerAlertDialogDescription>
              {leaveCommunityDescription(community, t)}
            </LearnerAlertDialogDescription>
          </LearnerAlertDialogHeader>
          <LearnerAlertDialogFooter>
            <LearnerButton asChild variant="outline">
              <LearnerAlertDialogCancel>{t("membership.stay")}</LearnerAlertDialogCancel>
            </LearnerButton>
            <LearnerButton asChild variant="destructive">
              <LearnerAlertDialogAction onClick={() => void leave(community)}>
                {community.billing
                  ? t("membership.leaveAndCancelBilling")
                  : t("membership.leave")}
              </LearnerAlertDialogAction>
            </LearnerButton>
          </LearnerAlertDialogFooter>
        </LearnerAlertDialogContent>
      </LearnerAlertDialog>
    </div>
  );
}
