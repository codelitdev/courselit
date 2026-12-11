import type { learnerCommunityMembershipSchema } from "@courselit/api-contract";
import type { useTranslations } from "use-intl";
import type { z } from "zod";

export type LearnerCommunityMembership = z.infer<typeof learnerCommunityMembershipSchema>;

export type LeaveCommunityResponse = { left: boolean; accessEndsAt: string | null };

type CommunityTranslate = ReturnType<typeof useTranslations<"community">>;

/** Formats an API timestamp as a date in the school's language. */
export type FormatDate = (iso: string) => string;

/**
 * What happens when the learner leaves. A subscription stops renewing and
 * access lasts until the paid period (or the free trial) ends; installments are cancelled and
 * free or one-time memberships end straight away.
 */
export function leaveCommunityDescription(
  community: Pick<LearnerCommunityMembership, "name" | "billing">,
  t: CommunityTranslate,
  formatDate: FormatDate,
) {
  const values = { community: community.name };
  if (!community.billing) return t("membership.loseAccess", values);
  if (community.billing.kind === "installment") {
    return t("membership.loseAccessInstallments", values);
  }
  // Nothing has been charged yet during a free trial, so "again" would be wrong.
  if (community.billing.trialing && community.billing.trialEndsAt) {
    return t("membership.loseAccessTrial", {
      ...values,
      date: formatDate(community.billing.trialEndsAt),
    });
  }
  return community.billing.currentPeriodEnd
    ? t("membership.loseAccessSubscriptionUntil", {
        ...values,
        date: formatDate(community.billing.currentPeriodEnd),
      })
    : t("membership.loseAccessSubscription", values);
}

/**
 * Whether the learner has already left this subscription community and is
 * only waiting for the paid period to run out.
 */
export function communityLeaveScheduled(
  community: Pick<LearnerCommunityMembership, "billing">,
): boolean {
  return community.billing?.kind === "subscription" && !!community.billing.accessEndsAt;
}

/** "Your membership ends on …" once the learner has left a subscription. */
export function membershipEndsNotice(
  community: Pick<LearnerCommunityMembership, "billing">,
  t: CommunityTranslate,
  formatDate: FormatDate,
): string | null {
  if (!communityLeaveScheduled(community)) return null;
  return t("membership.endsOn", { date: formatDate(community.billing!.accessEndsAt!) });
}

/** The toast after leaving, and the membership as the learner now sees it. */
export function afterLeaving(
  community: LearnerCommunityMembership,
  response: LeaveCommunityResponse,
  t: CommunityTranslate,
  formatDate: FormatDate,
): { message: string; community: LearnerCommunityMembership | null } {
  const values = { community: community.name };
  if (response.left || community.billing?.kind !== "subscription") {
    return {
      message: t(community.billing ? "membership.leftWithBilling" : "membership.left", values),
      community: null,
    };
  }
  // Still a member until the paid period ends.
  const accessEndsAt = response.accessEndsAt;
  return {
    message: accessEndsAt
      ? t("membership.leftScheduled", { ...values, date: formatDate(accessEndsAt) })
      : t("membership.leftScheduledPeriodEnd", values),
    community: accessEndsAt
      ? { ...community, billing: { ...community.billing, accessEndsAt } }
      : community,
  };
}

/**
 * The confirmation and outcome copy for withdrawing a join request. A request
 * that already paid is refunded, so the learner is told so before and after.
 */
export function withdrawRequestCopy(
  request: { name: string; paid: boolean },
  t: CommunityTranslate,
): { title: string; description: string; confirm: string; done: string; failed: string } {
  const values = { community: request.name };
  return {
    title: t("membership.withdrawTitle", values),
    description: t(
      request.paid ? "membership.withdrawDescriptionPaid" : "membership.withdrawDescription",
    ),
    confirm: t(request.paid ? "membership.withdrawAndRefund" : "membership.withdraw"),
    done: t(request.paid ? "membership.withdrawnRefunded" : "membership.withdrawn", values),
    failed: t("membership.withdrawFailed", values),
  };
}
