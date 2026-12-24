import { createHash } from "node:crypto";
import type { Clock } from "@codelitdev/platform";
import { and, eq, gt, isNotNull, isNull, lte, or, type SQL } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { banInForce, muteInForce } from "./learner-memberships.js";
import { queueMembershipContactSync } from "./membership-events.js";
import type { AppDb } from "./types.js";

/**
 * Community moderation state (issue #1046): bans, suspensions and mutes live
 * on the member's `learner_memberships` row (see its schema), and banned
 * emails in `community_email_bans`. The actions themselves are in
 * `community-moderation-actions.ts`.
 */

/**
 * A one-way digest of an email for `community_email_bans`. It is tied to the
 * school, so the same address in two schools gives two unrelated values.
 */
export function communityEmailDigest(schoolId: string, email: string): string {
  return createHash("sha256")
    .update(`${schoolId}:${email.trim().toLowerCase()}`)
    .digest("hex");
}

/**
 * The ban in force on a school account or email in a community, if any: the
 * account's own membership is banned or suspended, or the email was banned
 * (also after the banned account was deleted). `bannedUntil` is null for a
 * ban without an end.
 */
export async function communityBanFor(
  db: AppDb,
  input: {
    schoolId: string;
    communityId: string;
    communityPublicId: string;
    schoolAccountId?: string | null;
    email?: string | null;
  },
  now: Date,
): Promise<{ bannedUntil: Date | null } | null> {
  if (input.schoolAccountId) {
    const [membership] = await db
      .select({
        status: schema.learnerMemberships.status,
        bannedUntil: schema.learnerMemberships.bannedUntil,
      })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, input.schoolId),
          eq(schema.learnerMemberships.schoolAccountId, input.schoolAccountId),
          eq(schema.learnerMemberships.entityType, "community"),
          eq(schema.learnerMemberships.entityId, input.communityPublicId),
          eq(schema.learnerMemberships.isIncludedInPlan, false),
        ),
      )
      .limit(1);
    if (membership && banInForce(membership, now)) {
      return { bannedUntil: membership.bannedUntil };
    }
  }
  if (input.email) {
    const [ban] = await db
      .select({ bannedUntil: schema.communityEmailBans.bannedUntil })
      .from(schema.communityEmailBans)
      .where(
        and(
          eq(schema.communityEmailBans.communityId, input.communityId),
          eq(
            schema.communityEmailBans.emailDigest,
            communityEmailDigest(input.schoolId, input.email),
          ),
          or(
            isNull(schema.communityEmailBans.bannedUntil),
            gt(schema.communityEmailBans.bannedUntil, now),
          ),
        ),
      )
      .limit(1);
    if (ban) return { bannedUntil: ban.bannedUntil };
  }
  return null;
}

export type CommunityRestriction = {
  banned: boolean;
  muted: boolean;
};

/**
 * Whether a school account is banned (or suspended) from, or muted in, the
 * school's community. Spaces belong to the community, so this is what keeps
 * a banned member out of spaces a product purchase would otherwise open.
 *
 * Without `now`, the stored state is read as is: requests that reach the
 * community run `liftExpiredCommunityBans` first, so it is current.
 */
export async function communityRestrictionForAccount(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  now?: Date,
): Promise<CommunityRestriction> {
  const rows = await db
    .select({
      status: schema.learnerMemberships.status,
      bannedUntil: schema.learnerMemberships.bannedUntil,
      mutedAt: schema.learnerMemberships.mutedAt,
      mutedUntil: schema.learnerMemberships.mutedUntil,
    })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    );
  return {
    banned: rows.some((row) =>
      now ? banInForce(row, now) : row.status === "banned",
    ),
    muted: rows.some((row) => (now ? muteInForce(row, now) : Boolean(row.mutedAt))),
  };
}

/**
 * Ends suspensions and mutes whose time is up: a suspended membership goes
 * back to the status it had (or that payment events gave it meanwhile), and
 * expired email bans are dropped. Runs before community requests and on a
 * worker timer, so no one waits for a sweep to get back in. Scoped to one
 * school or account when given.
 */
export async function liftExpiredCommunityBans(
  db: AppDb,
  scope: { schoolId?: string; schoolAccountId?: string },
  clock: Clock,
): Promise<{ unbanned: number; unmuted: number }> {
  const now = clock.now();
  const scoped = (conditions: SQL[]) => {
    if (scope.schoolId) conditions.push(eq(schema.learnerMemberships.schoolId, scope.schoolId));
    if (scope.schoolAccountId) {
      conditions.push(eq(schema.learnerMemberships.schoolAccountId, scope.schoolAccountId));
    }
    return and(...conditions);
  };
  const expired = await db
    .select({
      id: schema.learnerMemberships.id,
      schoolId: schema.learnerMemberships.schoolId,
      schoolAccountId: schema.learnerMemberships.schoolAccountId,
      statusBeforeBan: schema.learnerMemberships.statusBeforeBan,
    })
    .from(schema.learnerMemberships)
    .where(
      scoped([
        eq(schema.learnerMemberships.status, "banned"),
        isNotNull(schema.learnerMemberships.bannedUntil),
        lte(schema.learnerMemberships.bannedUntil, now),
      ]),
    );
  let unbanned = 0;
  for (const row of expired) {
    const lifted = await db
      .update(schema.learnerMemberships)
      .set({
        status: row.statusBeforeBan ?? "active",
        bannedUntil: null,
        statusBeforeBan: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.learnerMemberships.id, row.id),
          eq(schema.learnerMemberships.status, "banned"),
          lte(schema.learnerMemberships.bannedUntil, now),
        ),
      )
      .returning({ id: schema.learnerMemberships.id });
    unbanned += lifted.length;
    if (lifted.length > 0) {
      await queueMembershipContactSync(db, {
        membership: row,
        previousStatus: "banned",
        nextStatus: row.statusBeforeBan ?? "active",
        clock,
      });
    }
  }
  const unmuted = await db
    .update(schema.learnerMemberships)
    .set({ mutedAt: null, mutedUntil: null, updatedAt: now })
    .where(
      scoped([
        isNotNull(schema.learnerMemberships.mutedAt),
        isNotNull(schema.learnerMemberships.mutedUntil),
        lte(schema.learnerMemberships.mutedUntil, now),
      ]),
    )
    .returning({ id: schema.learnerMemberships.id });
  // Ended email bans only ever end at the same time as the suspension they
  // came with, so they go when it is lifted (or by the school-wide sweep).
  if (unbanned > 0 || !scope.schoolAccountId) {
    await db
      .delete(schema.communityEmailBans)
      .where(
        and(
          ...(scope.schoolId ? [eq(schema.communityEmailBans.schoolId, scope.schoolId)] : []),
          isNotNull(schema.communityEmailBans.bannedUntil),
          lte(schema.communityEmailBans.bannedUntil, now),
        ),
      );
  }
  return { unbanned, unmuted: unmuted.length };
}
