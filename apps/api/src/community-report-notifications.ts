import type { Clock } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createAdminNotification } from "./notifications.js";
import { staffWithPermission } from "./purchase-notifications.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

/** Staff notification type for a member reporting a post, comment or reply. */
export const COMMUNITY_CONTENT_REPORTED_NOTIFICATION_TYPE =
  "community_content_reported";

export type CommunityContentReport = {
  schoolId: string;
  communityName: string;
  /** The reporter, who is never notified about their own report. */
  reporterAccountId: string;
  contentType: "post" | "comment" | "reply" | "message";
  /** The internal id of the reported post, or of the comment's post; null for a direct message. */
  postId: string | null;
  reason: string;
};

const REASON_PREVIEW_LENGTH = 200;

/** The staff alert for a report; `place` is the community or course name. */
export function contentReportedAlertText(
  report: Pick<CommunityContentReport, "contentType" | "reason">,
  place: string,
): { title: string; body: string } {
  const reason = report.reason.trim();
  const preview =
    reason.length > REASON_PREVIEW_LENGTH
      ? `${reason.slice(0, REASON_PREVIEW_LENGTH - 1).trimEnd()}…`
      : reason;
  return {
    title: `Content reported: ${place}`,
    body: `A member reported a ${report.contentType === "message" ? "direct message" : report.contentType} in “${place}”. Reason: ${preview}`,
  };
}

/**
 * Where the report is handled: a course discussion's reports are on the
 * course's settings and go to those who manage products; the others are in
 * the community's Reports tab and go to its moderators.
 */
async function reportScope(
  db: AppDb,
  report: CommunityContentReport,
): Promise<{
  place: string;
  href: string;
  permission: "products:write" | "communities:moderate";
}> {
  const [course] =
    report.postId === null
      ? []
      : await db
          .select({ publicId: schema.products.publicId, title: schema.products.title })
          .from(schema.communityPosts)
          .innerJoin(
            schema.products,
            and(
              eq(schema.products.schoolId, schema.communityPosts.schoolId),
              eq(schema.products.discussionSpaceId, schema.communityPosts.spaceId),
            ),
          )
          .where(
            and(
              eq(schema.communityPosts.schoolId, report.schoolId),
              eq(schema.communityPosts.id, report.postId),
            ),
          )
          .limit(1);
  if (course) {
    return {
      place: course.title,
      href: `/products/${encodeURIComponent(course.publicId)}/manage#set-discussions`,
      permission: "products:write",
    };
  }
  return {
    place: report.communityName,
    href: "/community/reports",
    permission: "communities:moderate",
  };
}

/**
 * Tells the school's owners and the staff who handle the report, in the app
 * and by email as their notification settings allow. The reporter is never
 * notified. Call it after the report is saved; delivery problems never fail
 * the caller.
 */
export async function notifyCommunityContentReported(
  db: AppDb,
  report: CommunityContentReport,
  clock: Clock,
): Promise<void> {
  try {
    const scope = await reportScope(db, report);
    const alert = contentReportedAlertText(report, scope.place);
    const recipients = await staffWithPermission(db, report.schoolId, scope.permission);
    for (const schoolAccountId of recipients) {
      if (schoolAccountId === report.reporterAccountId) continue;
      await createAdminNotification(
        db,
        { schoolId: report.schoolId, schoolAccountId },
        {
          type: COMMUNITY_CONTENT_REPORTED_NOTIFICATION_TYPE,
          ...alert,
          href: scope.href,
        },
        clock,
      );
    }
  } catch (error) {
    console.error("[CourseLit] Community report notification failed", {
      error: error instanceof Error ? error.message : String(error),
    }); // eslint-disable-line no-console
    reportError(error, "communities.report_notification");
  }
}
