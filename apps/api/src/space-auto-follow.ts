/**
 * Auto-follow: a community space with `follow` on (the admin's "Auto-follow on
 * join") is followed for a member when their community membership becomes
 * active, and when a plan change opens it for them. Existing members are never
 * changed by turning the setting on, and a space the member stopped following
 * (a `space_unfollows` row) is never followed back.
 *
 * Everything is one `INSERT … SELECT` per batch of members, whatever their
 * number, so a bulk approval stays set-based.
 */
import type { Clock } from "@codelitdev/platform";
import { type SQL, sql } from "drizzle-orm";
import type { AppDb } from "./types.js";

export type AutoFollowMember = {
  /** The member's school account (internal id). */
  schoolAccountId: string;
  /** The public id of the community plan the membership is on now. */
  paymentPlanId: string | null;
  /**
   * The membership as it was, when it was already active: only the spaces the
   * new plan opens and this one didn't are followed. Leave it out when the
   * membership has just become active.
   */
  previousActivePlanId?: string | null;
};

/** Members per statement: four parameters each, well under Postgres' limit. */
const AUTO_FOLLOW_BATCH_SIZE = 2000;

/**
 * Whether the community's unlock of space `s` opens it for a member on plan
 * `plan` (see `unlockedSpaceIds` in space-access.ts): an unlock without plans
 * opens it for every member, one with plans only for members on one of them.
 */
function communityUnlockOpens(communityPublicId: string, plan: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM space_unlocks u
    WHERE u.space_id = s.id
      AND u.entity_type = 'community'
      AND u.entity_id = ${communityPublicId}
      AND (
        NOT EXISTS (SELECT 1 FROM space_unlock_plans up WHERE up.unlock_id = u.id)
        OR EXISTS (
          SELECT 1 FROM space_unlock_plans up
          JOIN storefront_plans sp ON sp.id = up.payment_plan_id
          WHERE up.unlock_id = u.id AND sp.public_id = ${plan}
        )
      )
  )`;
}

/**
 * Follows, for each member, the community's auto-follow spaces their
 * membership opens, leaving out spaces they unfollowed and, for a plan change,
 * spaces their previous plan already opened. Course discussions aren't the
 * community's and are never followed here.
 */
export async function autoFollowCommunitySpaces(
  db: Pick<AppDb, "execute">,
  input: {
    schoolId: string;
    communityPublicId: string;
    members: readonly AutoFollowMember[];
  },
  clock: Clock,
): Promise<void> {
  const members = [
    ...new Map(input.members.map((member) => [member.schoolAccountId, member])).values(),
  ];
  if (members.length === 0) return;
  const now = clock.now().toISOString();
  for (let i = 0; i < members.length; i += AUTO_FOLLOW_BATCH_SIZE) {
    const batch = members.slice(i, i + AUTO_FOLLOW_BATCH_SIZE);
    const rows = sql.join(
      batch.map(
        (member) =>
          sql`(${member.schoolAccountId}::uuid, ${member.paymentPlanId}::text, ${
            member.previousActivePlanId !== undefined
          }::boolean, ${member.previousActivePlanId ?? null}::text)`,
      ),
      sql`, `,
    );
    await db.execute(sql`
      INSERT INTO space_followers (id, school_id, space_id, school_account_id, created_at)
      SELECT gen_random_uuid(), s.school_id, s.id, m.account_id, ${now}::timestamptz
      FROM (VALUES ${rows}) AS m(account_id, plan_id, was_active, previous_plan_id)
      JOIN spaces s ON s.school_id = ${input.schoolId}::uuid AND s.follow = true
      WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.discussion_space_id = s.id)
        AND ${communityUnlockOpens(input.communityPublicId, sql`m.plan_id`)}
        AND (
          NOT m.was_active
          OR NOT ${communityUnlockOpens(input.communityPublicId, sql`m.previous_plan_id`)}
        )
        AND NOT EXISTS (
          SELECT 1 FROM space_unfollows su
          WHERE su.space_id = s.id AND su.school_account_id = m.account_id
        )
      ON CONFLICT (space_id, school_account_id) DO NOTHING
    `);
  }
}

/**
 * The auto-follow a single membership write calls for, or null: a community
 * membership (not one a plan includes) that is active now, and either wasn't
 * before or moved to another plan.
 */
export function autoFollowForMembershipChange(
  previous: { status: string; paymentPlanId: string | null } | null,
  next: {
    entityType: string;
    isIncludedInPlan: boolean;
    status: string;
    schoolAccountId: string | null;
    paymentPlanId: string | null;
  },
): AutoFollowMember | null {
  if (next.entityType !== "community" || next.isIncludedInPlan) return null;
  if (next.status !== "active" || !next.schoolAccountId) return null;
  if (previous?.status !== "active") {
    return { schoolAccountId: next.schoolAccountId, paymentPlanId: next.paymentPlanId };
  }
  if (previous.paymentPlanId === next.paymentPlanId) return null;
  return {
    schoolAccountId: next.schoolAccountId,
    paymentPlanId: next.paymentPlanId,
    previousActivePlanId: previous.paymentPlanId,
  };
}
