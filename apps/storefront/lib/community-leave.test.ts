import { describe, expect, test } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl/core";
import {
  afterLeaving,
  communityLeaveScheduled,
  type LearnerCommunityMembership,
  leaveCommunityDescription,
  membershipEndsNotice,
} from "./community-leave";

const t = createTranslator({
  locale: "en",
  messages: getLearnerMessages("en"),
  namespace: "community",
});
const formatDate = (iso: string) => `<${iso.slice(0, 10)}>`;

function community(
  billing: LearnerCommunityMembership["billing"],
): LearnerCommunityMembership {
  return { name: "Makers", billing } as LearnerCommunityMembership;
}

const subscription = {
  kind: "subscription" as const,
  planName: "Monthly",
  currentPeriodEnd: "2026-04-10T00:00:00.000Z",
  accessEndsAt: null,
};

describe("leaving a community", () => {
  test("a subscriber keeps access until the period they paid for ends", () => {
    expect(leaveCommunityDescription(community(subscription), t, formatDate)).toBe(
      "Your subscription will be cancelled and you won't be charged again. You keep access to Makers, including its spaces, discussions, and any products included with your membership, until <2026-04-10>.",
    );
    expect(
      leaveCommunityDescription(
        community({ ...subscription, currentPeriodEnd: null }),
        t,
        formatDate,
      ),
    ).toContain("until the end of your current billing period");
  });

  test("free and installment memberships end at once", () => {
    expect(leaveCommunityDescription(community(null), t, formatDate)).toContain(
      "right away",
    );
    expect(
      leaveCommunityDescription(
        community({ ...subscription, kind: "installment" }),
        t,
        formatDate,
      ),
    ).toContain("remaining installments will be cancelled");
  });

  test("a subscriber who left stays a member until the end date", () => {
    const outcome = afterLeaving(
      community(subscription),
      { left: false, accessEndsAt: "2026-04-10T00:00:00.000Z" },
      t,
      formatDate,
    );
    expect(outcome.message).toBe(
      "Your subscription to Makers is cancelled. You keep access until <2026-04-10>.",
    );
    expect(outcome.community?.billing?.accessEndsAt).toBe("2026-04-10T00:00:00.000Z");
    expect(communityLeaveScheduled(outcome.community!)).toBe(true);
    expect(membershipEndsNotice(outcome.community!, t, formatDate)).toBe(
      "Your membership ends on <2026-04-10>.",
    );
  });

  test("without an end date the subscriber is told it ends with the billing period", () => {
    const outcome = afterLeaving(
      community(subscription),
      { left: false, accessEndsAt: null },
      t,
      formatDate,
    );
    expect(outcome.message).toContain("until the end of your current billing period");
    expect(outcome.community).not.toBeNull();
  });

  test("a membership that ended is gone", () => {
    expect(
      afterLeaving(community(null), { left: true, accessEndsAt: null }, t, formatDate),
    ).toEqual({ message: "You left Makers.", community: null });
    expect(
      afterLeaving(
        community({ ...subscription, kind: "installment" }),
        { left: true, accessEndsAt: null },
        t,
        formatDate,
      ).message,
    ).toBe("You left Makers. Your billing has been cancelled.");
  });

  test("an active membership shows no end notice", () => {
    expect(communityLeaveScheduled(community(subscription))).toBe(false);
    expect(membershipEndsNotice(community(subscription), t, formatDate)).toBeNull();
  });
});
