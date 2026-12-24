"use client";

import { EllipsisVertical, LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import {
  afterLeaving,
  communityLeaveScheduled,
  type LeaveCommunityResponse,
  type LearnerCommunityMembership,
  leaveCommunityDescription,
  membershipEndsNotice,
  withdrawRequestCopy,
} from "@/lib/community-leave";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  type CommunityWithViewerMembership,
  pendingCommunityRequest,
  requestMayAwaitPayment,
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
import { type CommunityRestriction, communityRestriction } from "@/lib/community-moderation";
import { LearnerCommunityWelcome } from "./learner-community-welcome";
import { useCommunityRestrictionText } from "./learner-member-moderation";

export { leaveCommunityDescription };

/**
 * The school's community, shown at the top of the learner's feed with the
 * way out of it. A school has at most one community, so there is nothing to
 * list: a learner who is not a member sees nothing here. An active member also
 * gets the community's welcome message and getting-started checklist under it.
 */
export function LearnerCommunityMembershipBar({
  onWritePost,
}: {
  /** Opens the post composer, for the checklist's "introduce yourself" step. */
  onWritePost?: () => void;
} = {}) {
  const t = useTranslations("community");
  const format = useFormatter();
  const formatDate = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: "long" });
  const router = useRouter();
  const schoolId = useSchoolId();
  const [community, setCommunity] = useState<LearnerCommunityMembership | null>(null);
  // A learner who asked to join lands here straight after; say the request
  // is with the school instead of showing an empty feed with no explanation.
  const [pendingRequest, setPendingRequest] = useState<PendingRequest | null>(null);
  // A banned, suspended or muted learner is told so instead of wondering why
  // the community is gone or the composer missing.
  const [restricted, setRestricted] = useState<{
    restriction: NonNullable<CommunityRestriction>;
    community: string;
  } | null>(null);
  const restrictionText = useCommunityRestrictionText();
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
        if (membership) {
          const restriction = communityRestriction(membership.membership);
          setRestricted(restriction ? { restriction, community: membership.name } : null);
          return;
        }
        // The school's one community, looked up the way `/join` does.
        const detail = await requestJson<
          CommunityWithViewerMembership & {
            membership?: Parameters<typeof communityRestriction>[0];
          }
        >(publicApiPath(schoolId, "/communities/community"));
        if (!active) return;
        // An unpaid request on a paid plan is offered checkout again.
        const paidPlanIds = requestMayAwaitPayment(detail)
          ? await requestJson<{ items: Array<{ id: string; type: string }> }>(
              publicApiPath(schoolId, "/communities/community/plans"),
            )
              .then(
                (plans) =>
                  new Set(
                    plans.items.filter((plan) => plan.type !== "free").map((plan) => plan.id),
                  ),
              )
              .catch(() => new Set<string>())
          : new Set<string>();
        if (!active) return;
        setPendingRequest(pendingCommunityRequest(detail, paidPlanIds));
        const restriction = communityRestriction(detail.membership);
        setRestricted(restriction ? { restriction, community: detail.name } : null);
      })
      .catch(() => {
        // Without the membership there is nothing to leave; the feed still works.
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  const restrictionNotice = restricted ? (
    <LearnerText2 className="basis-full text-muted-foreground" role="status">
      {restrictionText(restricted.restriction, restricted.community)}
    </LearnerText2>
  ) : null;

  if (!community) {
    if (restrictionNotice) return restrictionNotice;
    if (!pendingRequest) return null;
    return (
      <PendingCommunityRequest
        request={pendingRequest}
        onWithdrawn={() => setPendingRequest(null)}
      />
    );
  }

  async function leave(target: LearnerCommunityMembership) {
    setLeaving(true);
    try {
      const response = await requestJson<LeaveCommunityResponse>(
        `/api/v1/learner/communities/${encodeURIComponent(target.id)}/leave`,
        { method: "POST", body: JSON.stringify({}) },
      );
      const outcome = afterLeaving(target, response, t, formatDate);
      setCommunity(outcome.community);
      toast.success(outcome.message);
      if (!outcome.community) {
        // Spaces and posts this community unlocked are no longer available.
        router.refresh();
        window.dispatchEvent(new Event(LEARNER_ACCESS_CHANGED));
      }
    } catch {
      toast.error(t("membership.leaveFailed", { community: target.name }));
    } finally {
      setLeaving(false);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <LearnerText2 component="span" className="min-w-0 truncate font-medium">
          {community.name}
        </LearnerText2>
        {community.membership?.role === "moderator" ? (
          <LearnerBadge variant="secondary">{t("membership.moderator")}</LearnerBadge>
        ) : null}
        {communityLeaveScheduled(community) ? (
          <LearnerText2 component="span" className="text-muted-foreground" role="status">
            {membershipEndsNotice(community, t, formatDate)}
          </LearnerText2>
        ) : null}
        {community.canLeave && !communityLeaveScheduled(community) ? (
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
                {leaveCommunityDescription(community, t, formatDate)}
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
        {restrictionNotice}
      </div>
      {community.membership?.status === "active" ? (
        <LearnerCommunityWelcome communityId={community.id} onWritePost={onWritePost} />
      ) : null}
    </>
  );
}

type PendingRequest = NonNullable<ReturnType<typeof pendingCommunityRequest>>;

/**
 * The learner's request to join, waiting for the school, and the way to take
 * it back. Withdrawing a request that already paid refunds the payment.
 */
function PendingCommunityRequest({
  request,
  onWithdrawn,
}: {
  request: PendingRequest;
  onWithdrawn: () => void;
}) {
  const t = useTranslations("community");
  const errorText = useLearnerErrorMessage();
  const schoolId = useSchoolId();
  const [confirming, setConfirming] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [paying, setPaying] = useState(false);
  const copy = withdrawRequestCopy(request, t);

  // The same checkout `/join` starts, for the plan the request is on.
  async function completePayment(planId: string) {
    setPaying(true);
    try {
      const session = await requestJson<{ id: string }>(
        publicApiPath(schoolId, "/checkout-sessions"),
        { method: "POST", body: JSON.stringify({ communityId: request.id, planId }) },
      );
      window.location.assign(`/checkout?session=${encodeURIComponent(session.id)}`);
    } catch (caught) {
      toast.error(errorText(caught, t("errors.join")));
      setPaying(false);
    }
  }

  async function withdraw() {
    setWithdrawing(true);
    try {
      await requestJson<LeaveCommunityResponse>(
        `/api/v1/learner/communities/${encodeURIComponent(request.id)}/leave`,
        { method: "POST", body: JSON.stringify({}) },
      );
      toast.success(copy.done);
      onWithdrawn();
    } catch {
      toast.error(copy.failed);
    } finally {
      setWithdrawing(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <LearnerText2 className="min-w-0 flex-1 text-muted-foreground" role="status">
        {request.unpaidPlanId
          ? t("membership.paymentIncomplete", { community: request.name })
          : t("membership.pending", { community: request.name })}
      </LearnerText2>
      {request.unpaidPlanId ? (
        <LearnerButton
          type="button"
          size="sm"
          disabled={paying}
          onClick={() => void completePayment(request.unpaidPlanId!)}
        >
          {t("membership.completePayment")}
        </LearnerButton>
      ) : null}
      <LearnerButton
        type="button"
        variant="outline"
        size="sm"
        disabled={withdrawing}
        onClick={() => setConfirming(true)}
      >
        {t("membership.withdraw")}
      </LearnerButton>
      <LearnerAlertDialog open={confirming} onOpenChange={setConfirming}>
        <LearnerAlertDialogContent>
          <LearnerAlertDialogHeader>
            <LearnerAlertDialogTitle>{copy.title}</LearnerAlertDialogTitle>
            <LearnerAlertDialogDescription>{copy.description}</LearnerAlertDialogDescription>
          </LearnerAlertDialogHeader>
          <LearnerAlertDialogFooter>
            <LearnerButton asChild variant="outline">
              <LearnerAlertDialogCancel>{t("membership.keepRequest")}</LearnerAlertDialogCancel>
            </LearnerButton>
            <LearnerButton asChild variant="destructive">
              <LearnerAlertDialogAction onClick={() => void withdraw()}>
                {copy.confirm}
              </LearnerAlertDialogAction>
            </LearnerButton>
          </LearnerAlertDialogFooter>
        </LearnerAlertDialogContent>
      </LearnerAlertDialog>
    </div>
  );
}
