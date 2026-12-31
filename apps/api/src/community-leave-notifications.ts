import type { Clock } from "@codelitdev/platform";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { schoolSiteUrl } from "./membership-events.js";
import { createAdminNotification } from "./notifications.js";
import { staffAlertRecipients } from "./purchase-notifications.js";
import { emailTimeZone, queueSchoolEmail, renderSchoolEmail } from "./school-emails.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

/** Staff notification type for a paying member leaving a community. */
export const COMMUNITY_MEMBER_LEFT_NOTIFICATION_TYPE = "community_member_left";

export type CommunityLeave = {
  schoolId: string;
  schoolAccountId: string;
  membershipPublicId: string;
  communityName: string;
  planName: string | null;
  /**
   * How the paid membership ends: `scheduled` keeps access until the paid
   * period ends, `installments` stopped the remaining installments at once,
   * `ended` is any other paid membership, which ends now.
   */
  ending: "scheduled" | "installments" | "ended";
  /** When access ends, for a scheduled ending; null if the provider didn't say. */
  accessEndsAt: Date | null;
};

/** Staff alerts use one fixed locale, like the English admin app. */
function staffDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone }).format(date);
}

/** The staff alert for a paying member leaving. */
export function memberLeftAlertText(
  leave: Pick<CommunityLeave, "communityName" | "planName" | "ending" | "accessEndsAt">,
  who: string,
  timeZone: string,
): { title: string; body: string } {
  const plan = leave.planName ? ` (${leave.planName} plan)` : "";
  if (leave.ending === "scheduled") {
    return {
      title: `Member cancelled: ${leave.communityName}`,
      body: `${who} cancelled their subscription to ${leave.communityName}${plan}. ${
        leave.accessEndsAt
          ? `They keep access until ${staffDate(leave.accessEndsAt, timeZone)}, and won't be charged again.`
          : "They keep access until the end of their current billing period, and won't be charged again."
      }`,
    };
  }
  return {
    title: `Member left: ${leave.communityName}`,
    body: `${who} left ${leave.communityName}${plan}.${
      leave.ending === "installments"
        ? " Their remaining installments were cancelled."
        : ""
    }`,
  };
}

async function queueLeaveConfirmation(
  tx: AppDb,
  leave: CommunityLeave,
  account: { email: string },
  school: { name: string; locale: string; timeZone: string },
  clock: Clock,
) {
  const origin = await schoolSiteUrl(tx, leave.schoolId);
  if (!origin) return;
  const { locale, t, format } = createLearnerTranslator(school.locale);
  const community = leave.communityName;
  const scheduled = leave.ending === "scheduled";
  const paragraphs = scheduled
    ? [
        t("emails.communityLeft.cancelledBody", { community }),
        leave.accessEndsAt
          ? t("emails.communityLeft.accessUntil", {
              community,
              date: format.dateTime(leave.accessEndsAt, {
                dateStyle: "long",
                timeZone: school.timeZone,
              }),
            })
          : t("emails.communityLeft.accessUntilPeriodEnd", { community }),
      ]
    : [
        t("emails.communityLeft.leftBody", { community }),
        ...(leave.ending === "installments"
          ? [t("emails.communityLeft.installmentsCancelled")]
          : []),
      ];
  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs,
    button: scheduled
      ? { label: t("emails.communityLeft.goToCommunity"), url: `${origin}/dashboard` }
      : {
          label: t("emails.communityLeft.viewPurchases"),
          url: `${origin}/dashboard/account/purchases`,
        },
  });
  await queueSchoolEmail(
    tx,
    leave.schoolId,
    {
      to: account.email,
      subject: scheduled
        ? t("emails.communityLeft.subjectCancelled", { community })
        : t("emails.communityLeft.subjectLeft", { community }),
      ...rendered,
      idempotencyKey: `community-left:${leave.membershipPublicId}:${leave.ending}`,
    },
    clock,
  );
}

/**
 * Confirms to a paying member that they left (and when their access ends),
 * from the school, and tells the owner and community managers, in the app
 * and by email as their notification settings allow. Free members leaving
 * notify nobody. Call it after the leave has committed; delivery problems
 * never fail the caller.
 */
export async function notifyCommunityMemberLeft(
  db: AppDb,
  leave: CommunityLeave,
  clock: Clock,
): Promise<void> {
  try {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      const [row] = await tx
        .select({
          email: schema.schoolAccounts.email,
          displayName: schema.schoolAccounts.displayName,
          status: schema.schoolAccounts.status,
          schoolName: schema.schools.name,
          schoolLocale: schema.schools.locale,
          schoolTimeZone: schema.schools.timeZone,
        })
        .from(schema.schoolAccounts)
        .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolAccounts.schoolId))
        .where(
          and(
            eq(schema.schoolAccounts.id, leave.schoolAccountId),
            eq(schema.schoolAccounts.schoolId, leave.schoolId),
          ),
        )
        .limit(1);
      if (!row) return;
      const timeZone = emailTimeZone(row.schoolTimeZone);
      if (row.status !== "deletion_pending") {
        await queueLeaveConfirmation(
          tx,
          leave,
          row,
          { name: row.schoolName, locale: row.schoolLocale, timeZone },
          clock,
        );
      }
      const who = row.displayName?.trim() || row.email || "A learner";
      const alert = memberLeftAlertText(leave, who, timeZone);
      for (const schoolAccountId of await staffAlertRecipients(
        tx,
        leave.schoolId,
        "community",
      )) {
        await createAdminNotification(
          tx,
          { schoolId: leave.schoolId, schoolAccountId },
          {
            type: COMMUNITY_MEMBER_LEFT_NOTIFICATION_TYPE,
            ...alert,
            href: "/community/memberships",
          },
          clock,
        );
      }
    });
  } catch (error) {
    console.error("[CourseLit] Community leave notification failed", {
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "communities.leave_notification");
  }
}
