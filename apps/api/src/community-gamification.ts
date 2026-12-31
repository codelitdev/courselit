/**
 * Community gamification (#993): points, leaderboards, streaks and challenges.
 *
 * Points live in an append-only ledger (`community_point_events`): every
 * award is a row, and taking one back is another row with the points negated.
 * Totals are sums over the ledger, never counters, so they can be audited and
 * recomputed.
 *
 * Point rules, while the owner has gamification on (off by default):
 * - a post, a comment or reply, a vote in someone else's poll, and "going" to
 *   a community event earn the owner's point values;
 * - a reaction to a member's post, comment or reply earns its author points,
 *   but not their own reactions, and at most `reactionPointsDailyCap` points a
 *   day (in the school's time zone);
 * - removing a post or comment (by its author or a moderator) takes back its
 *   points and those of the reactions and poll votes on it, as does a removed
 *   reaction, a withdrawn poll vote or a changed RSVP. Taking back always
 *   happens, even with gamification off, so totals mirror live content.
 * - completing a challenge earns its bonus points.
 *
 * Leaderboards count only active members who aren't muted, so banned,
 * suspended, removed and muted members drop off. Members see each other on
 * them only when the owner turned the member directory on and the member
 * shows in it (they opted in, or are on the school's team); everyone else
 * keeps their rank as a hidden member.
 *
 * Streaks are consecutive days (school time zone, UTC without one) on which a
 * member posted, commented or reacted, read from those records directly.
 */
import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import {
  canonicalTimeZone,
  communityChallengeStatus,
  communityStreak,
  type CommunityChallengeGoal,
  type CommunityLeaderboardPeriod,
  type CommunityPointValues,
  type CommunityStreak,
  dayInTimeZone,
  leaderboardPeriodStart,
  resolveCommunityPointValues,
} from "@courselit/api-contract";
import { and, asc, count, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { communityRestrictionForAccount } from "./community-moderation.js";
import * as schema from "./db/schema/index.js";
import type { CommunityPointLedgerAction } from "./db/schema/community-gamification.js";
import { schoolLearnerTranslator } from "./learner-translator.js";
import { createLearnerNotification } from "./notifications.js";
import type { CourseLitPermission } from "./permissions.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };
type CommunityRow = typeof schema.communities.$inferSelect;
type ChallengeRow = typeof schema.communityChallenges.$inferSelect;

/** How far back a streak is looked for. */
const STREAK_LOOKBACK_DAYS = 400;
/** How many top members Home shows. */
const HOME_TOP_MEMBERS = 5;

export type GamificationViewer = {
  schoolId: string;
  /** The viewer's school account (internal id). */
  learnerId: string;
};

export type CommunityGamificationSettingsDto = {
  communityId: string;
  enabled: boolean;
  points: CommunityPointValues;
  reactionPointsDailyCap: number;
};

export type LeaderboardMemberDto = {
  id: string;
  name: string;
  imageUrl: string | null;
};

export type CommunityLeaderboardDto = {
  period: CommunityLeaderboardPeriod;
  since: string | null;
  items: Array<{ rank: number; points: number; member: LeaderboardMemberDto }>;
};

export type LearnerLeaderboardEntryDto = {
  rank: number;
  points: number;
  member: LeaderboardMemberDto | null;
  isViewer: boolean;
};

export type LearnerLeaderboardDto = {
  period: CommunityLeaderboardPeriod;
  since: string | null;
  items: LearnerLeaderboardEntryDto[];
  viewer: { rank: number | null; points: number };
};

export type CommunityChallengeDto = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  goal: CommunityChallengeGoal;
  goalCount: number;
  spaceId: string | null;
  spaceName: string | null;
  bonusPoints: number;
  status: "upcoming" | "active" | "ended";
  participants: number;
  completions: number;
  createdAt: string;
  updatedAt: string;
};

export type LearnerCommunityChallengeDto = Omit<
  CommunityChallengeDto,
  "completions" | "createdAt" | "updatedAt"
> & { joined: boolean; progress: number; completedAt: string | null };

export type LearnerCommunityGamificationDto = {
  communityId: string;
  enabled: boolean;
  pointValues: CommunityPointValues;
  reactionPointsDailyCap: number;
  points: { week: number; month: number; allTime: number };
  weekRank: number | null;
  streak: CommunityStreak;
  topThisWeek: LearnerLeaderboardEntryDto[];
  challenges: LearnerCommunityChallengeDto[];
};

function forbidden(): Result<never> {
  return { ok: false, error: createPlatformError("forbidden") };
}

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

function invalid(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

function conflict(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("conflict", { safeDetails: { reason } }),
  };
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  return ((result as { rows?: unknown[] }).rows ?? []) as Array<
    Record<string, unknown>
  >;
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dayKey(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** The school's community and what its gamification is set to. */
export type GamificationConfig = {
  community: CommunityRow;
  enabled: boolean;
  values: CommunityPointValues;
  reactionPointsDailyCap: number;
  /** The school's time zone as Postgres and Intl know it. */
  timeZone: string;
};

function configFor(
  community: CommunityRow,
  schoolTimeZone: string | null,
): GamificationConfig {
  return {
    community,
    enabled: community.gamificationEnabled,
    values: resolveCommunityPointValues(community.gamificationPoints),
    reactionPointsDailyCap: community.reactionPointsDailyCap,
    timeZone: (schoolTimeZone && canonicalTimeZone(schoolTimeZone)) || "UTC",
  };
}

/** The school's one community (live), with its gamification settings. */
export async function schoolGamificationConfig(
  db: AppDb,
  schoolId: string,
): Promise<GamificationConfig | null> {
  const [row] = await db
    .select({ community: schema.communities, timeZone: schema.schools.timeZone })
    .from(schema.communities)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.communities.schoolId))
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return row ? configFor(row.community, row.timeZone) : null;
}

async function loadConfig(
  db: AppDb,
  schoolId: string,
  idOrSlug: string,
): Promise<GamificationConfig | null> {
  const config = await schoolGamificationConfig(db, schoolId);
  if (!config) return null;
  return config.community.publicId === idOrSlug || config.community.slug === idOrSlug
    ? config
    : null;
}

function settingsDto(config: GamificationConfig): CommunityGamificationSettingsDto {
  return {
    communityId: config.community.publicId,
    enabled: config.enabled,
    points: config.values,
    reactionPointsDailyCap: config.reactionPointsDailyCap,
  };
}

export async function getCommunityGamificationSettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
): Promise<Result<CommunityGamificationSettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:read"))
    return forbidden();
  const config = await loadConfig(db, context.tenantId, communityId);
  if (!config) return notFound();
  return { ok: true, value: settingsDto(config) };
}

export async function updateCommunityGamificationSettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  input: {
    enabled?: boolean;
    points?: Partial<CommunityPointValues>;
    reactionPointsDailyCap?: number;
  },
  clock: Clock,
): Promise<Result<CommunityGamificationSettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:write"))
    return forbidden();
  const schoolId = context.tenantId;
  const config = await loadConfig(db, schoolId, communityId);
  if (!config) return notFound();
  const now = clock.now();
  const updates: Partial<typeof schema.communities.$inferInsert> = { updatedAt: now };
  if (input.enabled !== undefined) updates.gamificationEnabled = input.enabled;
  if (input.points) {
    const defined = Object.fromEntries(
      Object.entries(input.points).filter(([, value]) => value !== undefined),
    );
    updates.gamificationPoints = { ...config.values, ...defined };
  }
  if (input.reactionPointsDailyCap !== undefined)
    updates.reactionPointsDailyCap = input.reactionPointsDailyCap;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.communities)
      .set(updates)
      .where(
        and(
          eq(schema.communities.id, config.community.id),
          eq(schema.communities.schoolId, schoolId),
        ),
      )
      .returning();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: context.principalId,
      action: "community.gamification_updated",
      resourceType: "community",
      resourceId: config.community.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return row!;
  });
  return { ok: true, value: settingsDto(configFor(updated, config.timeZone)) };
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

const ledger = schema.communityPointEvents;

/** Awards for these sources that haven't been taken back. */
async function standingAwards(
  db: AppDb,
  where: {
    schoolId: string;
    sourceIds: readonly string[];
    action?: CommunityPointLedgerAction;
    schoolAccountId?: string;
  },
) {
  if (where.sourceIds.length === 0) return [];
  const revoked = sql`EXISTS (SELECT 1 FROM community_point_events r WHERE r.revokes_id = ${ledger.id})`;
  return db
    .select()
    .from(ledger)
    .where(
      and(
        eq(ledger.schoolId, where.schoolId),
        inArray(ledger.sourceId, [...where.sourceIds]),
        isNull(ledger.revokesId),
        gt(ledger.points, 0),
        where.action ? eq(ledger.action, where.action) : undefined,
        where.schoolAccountId
          ? eq(ledger.schoolAccountId, where.schoolAccountId)
          : undefined,
        sql`NOT ${revoked}`,
      ),
    );
}

/**
 * Awards a member points for one source, once: while an award for it stands,
 * nothing more is added. Returns the points awarded (0 when gamification is
 * off, the action is worth nothing, or the daily reaction cap is reached).
 */
export async function awardCommunityPoints(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    action: CommunityPointLedgerAction;
    sourceId: string;
    /** Bonus points; other actions use the owner's point values. */
    points?: number;
  },
  clock: Clock,
  known?: GamificationConfig | null,
): Promise<number> {
  const config =
    known === undefined ? await schoolGamificationConfig(db, input.schoolId) : known;
  if (!config?.enabled) return 0;
  let points = input.points ?? pointValueFor(config.values, input.action);
  if (points <= 0) return 0;
  const standing = await standingAwards(db, {
    schoolId: input.schoolId,
    sourceIds: [input.sourceId],
    action: input.action,
    schoolAccountId: input.schoolAccountId,
  });
  if (standing.length > 0) return 0;
  const now = clock.now();
  const day = dayInTimeZone(now, config.timeZone);
  if (input.action === "reaction_received") {
    const [row] = await db
      .select({ total: sql<number>`coalesce(sum(${ledger.points}), 0)` })
      .from(ledger)
      .where(
        and(
          eq(ledger.schoolAccountId, input.schoolAccountId),
          eq(ledger.action, "reaction_received"),
          eq(ledger.day, day),
        ),
      );
    points = Math.min(points, config.reactionPointsDailyCap - num(row?.total));
    if (points <= 0) return 0;
  }
  await db.insert(ledger).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    communityId: config.community.id,
    schoolAccountId: input.schoolAccountId,
    action: input.action,
    sourceId: input.sourceId,
    points,
    revokesId: null,
    day,
    createdAt: now,
  });
  return points;
}

function pointValueFor(
  values: CommunityPointValues,
  action: CommunityPointLedgerAction,
): number {
  switch (action) {
    case "post":
      return values.post;
    case "comment":
      return values.comment;
    case "reaction_received":
      return values.reactionReceived;
    case "poll_vote":
      return values.pollVote;
    case "event_rsvp":
      return values.eventRsvp;
    case "challenge_bonus":
      return 0;
  }
}

/**
 * Takes back the standing awards for these sources (of one action, and one
 * member, when given). Each award is taken back once, in the day it was
 * earned. Returns how many were taken back.
 */
export async function revokeCommunityPoints(
  db: AppDb,
  input: {
    schoolId: string;
    sourceIds: readonly string[];
    action?: CommunityPointLedgerAction;
    schoolAccountId?: string;
  },
  clock: Clock,
): Promise<number> {
  const awards = await standingAwards(db, input);
  if (awards.length === 0) return 0;
  const now = clock.now();
  const inserted = await db
    .insert(ledger)
    .values(
      awards.map((award) => ({
        id: uuidv7(clock),
        schoolId: award.schoolId,
        communityId: award.communityId,
        schoolAccountId: award.schoolAccountId,
        action: award.action,
        sourceId: award.sourceId,
        points: -award.points,
        revokesId: award.id,
        day: award.day,
        createdAt: now,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: ledger.id });
  return inserted.length;
}

// ---------------------------------------------------------------------------
// What earns points (called from the write paths)
// ---------------------------------------------------------------------------

/**
 * A muted member can still write in course discussions, but takes no part in
 * the community meanwhile: what they write earns no points and completes no
 * challenge.
 */
async function mutedInCommunity(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string },
  clock: Clock,
): Promise<boolean> {
  const { muted } = await communityRestrictionForAccount(
    db,
    input.schoolId,
    input.schoolAccountId,
    clock.now(),
  );
  return muted;
}

/** A member started a post: its points, and any challenge it completes. */
export async function pointsForNewPost(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; postId: string },
  clock: Clock,
): Promise<void> {
  if (await mutedInCommunity(db, input, clock)) return;
  const config = await schoolGamificationConfig(db, input.schoolId);
  await awardCommunityPoints(
    db,
    { ...input, action: "post", sourceId: input.postId },
    clock,
    config,
  );
  await completeChallenges(db, input.schoolId, input.schoolAccountId, clock, config);
}

/** A member commented or replied: its points, and any challenge it completes. */
export async function pointsForNewComment(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; commentId: string },
  clock: Clock,
): Promise<void> {
  if (await mutedInCommunity(db, input, clock)) return;
  const config = await schoolGamificationConfig(db, input.schoolId);
  await awardCommunityPoints(
    db,
    { ...input, action: "comment", sourceId: input.commentId },
    clock,
    config,
  );
  await completeChallenges(db, input.schoolId, input.schoolAccountId, clock, config);
}

/**
 * Someone reacted to a member's post, comment or reply (or took the reaction
 * back). Reacting to your own content earns nothing.
 */
export async function pointsForReaction(
  db: AppDb,
  input: {
    schoolId: string;
    reactionId: string;
    reactorId: string;
    authorId: string | null;
    active: boolean;
  },
  clock: Clock,
): Promise<void> {
  if (!input.active) {
    await revokeCommunityPoints(
      db,
      {
        schoolId: input.schoolId,
        sourceIds: [input.reactionId],
        action: "reaction_received",
      },
      clock,
    );
    return;
  }
  if (!input.authorId || input.authorId === input.reactorId) return;
  await awardCommunityPoints(
    db,
    {
      schoolId: input.schoolId,
      schoolAccountId: input.authorId,
      action: "reaction_received",
      sourceId: input.reactionId,
    },
    clock,
  );
}

/**
 * A member voted in a poll (or withdrew their vote). Voting in your own poll
 * earns nothing, and changing a vote earns nothing more.
 */
export async function pointsForPollVote(
  db: AppDb,
  input: {
    schoolId: string;
    postId: string;
    voterId: string;
    authorId: string | null;
    voted: boolean;
  },
  clock: Clock,
): Promise<void> {
  if (!input.voted) {
    await revokeCommunityPoints(
      db,
      {
        schoolId: input.schoolId,
        sourceIds: [input.postId],
        action: "poll_vote",
        schoolAccountId: input.voterId,
      },
      clock,
    );
    return;
  }
  if (input.authorId === input.voterId) return;
  await awardCommunityPoints(
    db,
    {
      schoolId: input.schoolId,
      schoolAccountId: input.voterId,
      action: "poll_vote",
      sourceId: input.postId,
    },
    clock,
  );
}

/** A poll's votes were all cleared (its options were replaced): their points go too. */
export async function pointsForClearedPoll(
  db: AppDb,
  schoolId: string,
  postId: string,
  clock: Clock,
): Promise<void> {
  await revokeCommunityPoints(
    db,
    { schoolId, sourceIds: [postId], action: "poll_vote" },
    clock,
  );
}

/** A member answered a community event: "going" earns points, anything else takes them back. */
export async function pointsForEventRsvp(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; eventId: string; going: boolean },
  clock: Clock,
): Promise<void> {
  if (input.going) {
    await awardCommunityPoints(
      db,
      {
        schoolId: input.schoolId,
        schoolAccountId: input.schoolAccountId,
        action: "event_rsvp",
        sourceId: input.eventId,
      },
      clock,
    );
    return;
  }
  await revokeCommunityPoints(
    db,
    {
      schoolId: input.schoolId,
      sourceIds: [input.eventId],
      action: "event_rsvp",
      schoolAccountId: input.schoolAccountId,
    },
    clock,
  );
}

/**
 * Posts and comments were removed: take back their points, and those of the
 * reactions to them and the votes in their polls.
 */
export async function pointsForRemovedContent(
  db: AppDb,
  schoolId: string,
  input: { postIds: readonly string[]; commentIds: readonly string[] },
  clock: Clock,
): Promise<void> {
  const contentIds = [...input.postIds, ...input.commentIds];
  if (contentIds.length === 0) return;
  const reactions = await db
    .select({ id: schema.communityReactions.id })
    .from(schema.communityReactions)
    .where(
      and(
        eq(schema.communityReactions.schoolId, schoolId),
        inArray(schema.communityReactions.entityId, contentIds),
      ),
    );
  await revokeCommunityPoints(
    db,
    { schoolId, sourceIds: [...contentIds, ...reactions.map((row) => row.id)] },
    clock,
  );
}

// ---------------------------------------------------------------------------
// Leaderboards
// ---------------------------------------------------------------------------

type RankedRow = {
  accountId: string;
  points: number;
  rank: number;
  publicId: string;
  name: string;
  imageUrl: string | null;
};

/**
 * Members ranked by points since `since` (all time when null): the top
 * `limit`, plus the viewer's own row when given. Only active, unmuted members
 * of the community count; equal points share a rank.
 */
async function rankedMembers(
  db: AppDb,
  config: GamificationConfig,
  since: string | null,
  limit: number,
  now: Date,
  viewerId?: string,
): Promise<RankedRow[]> {
  const community = config.community;
  const result = await db.execute(sql`
    WITH totals AS (
      SELECT e.school_account_id, sum(e.points)::int AS points
      FROM community_point_events e
      WHERE e.community_id = ${community.id}
        ${since ? sql`AND e.day >= ${since}::date` : sql``}
        AND EXISTS (
          SELECT 1 FROM learner_memberships m
          WHERE m.school_id = e.school_id
            AND m.school_account_id = e.school_account_id
            AND m.entity_type = 'community'
            AND m.entity_id = ${community.publicId}
            AND m.is_included_in_plan = false
            AND m.status = 'active'
            AND (m.muted_at IS NULL OR (m.muted_until IS NOT NULL AND m.muted_until <= ${now.toISOString()}::timestamptz))
        )
      GROUP BY e.school_account_id
      HAVING sum(e.points) > 0
    ), ranked AS (
      SELECT school_account_id, points,
        rank() OVER (ORDER BY points DESC) AS rank,
        row_number() OVER (ORDER BY points DESC, school_account_id) AS position
      FROM totals
    )
    SELECT r.school_account_id, r.points, r.rank, a.public_id, a.display_name, a.avatar
    FROM ranked r
    INNER JOIN school_accounts a ON a.id = r.school_account_id
    WHERE r.position <= ${limit}
      ${viewerId ? sql`OR r.school_account_id = ${viewerId}` : sql``}
    ORDER BY r.position`);
  return rowsOf(result).map((row) => {
    const avatar = (
      typeof row.avatar === "string" ? JSON.parse(row.avatar) : row.avatar
    ) as { url?: unknown } | null;
    return {
      accountId: String(row.school_account_id),
      points: num(row.points),
      rank: num(row.rank),
      publicId: String(row.public_id),
      name: String(row.display_name ?? ""),
      imageUrl: typeof avatar?.url === "string" ? avatar.url : null,
    };
  });
}

function periodSince(
  config: GamificationConfig,
  period: CommunityLeaderboardPeriod,
  now: Date,
) {
  return leaderboardPeriodStart(period, dayInTimeZone(now, config.timeZone));
}

export async function getCommunityLeaderboard(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  query: { period: CommunityLeaderboardPeriod; limit: number },
  clock: Clock,
): Promise<Result<CommunityLeaderboardDto>> {
  if (!context.tenantId || !context.permissions.has("communities:read"))
    return forbidden();
  const config = await loadConfig(db, context.tenantId, communityId);
  if (!config) return notFound();
  const now = clock.now();
  const since = periodSince(config, query.period, now);
  const rows = await rankedMembers(db, config, since, query.limit, now);
  return {
    ok: true,
    value: {
      period: query.period,
      since,
      items: rows.map((row) => ({
        rank: row.rank,
        points: row.points,
        member: { id: row.publicId, name: row.name, imageUrl: row.imageUrl },
      })),
    },
  };
}

/**
 * Which of these members a member may see on a leaderboard: those the member
 * directory shows, so members who opted in and the school's team.
 */
async function visibleToMembers(
  db: AppDb,
  community: CommunityRow,
  accountIds: readonly string[],
): Promise<Set<string>> {
  if (!community.directoryEnabled || accountIds.length === 0) return new Set();
  const [listed, team] = await Promise.all([
    db
      .select({ id: schema.communityMemberProfiles.schoolAccountId })
      .from(schema.communityMemberProfiles)
      .where(
        and(
          eq(schema.communityMemberProfiles.communityId, community.id),
          inArray(schema.communityMemberProfiles.schoolAccountId, [...accountIds]),
          eq(schema.communityMemberProfiles.showInDirectory, true),
        ),
      ),
    db
      .select({ id: schema.memberships.schoolAccountId })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.schoolId, community.schoolId),
          inArray(schema.memberships.schoolAccountId, [...accountIds]),
        ),
      ),
  ]);
  return new Set([...listed, ...team].map((row) => row.id).filter((id): id is string => Boolean(id)));
}

/**
 * Leaderboard entries as a member sees them: someone who doesn't show in the
 * member directory keeps their rank and points, but not their name or photo.
 * The viewer always sees themselves.
 */
export function learnerLeaderboardEntries(
  rows: readonly RankedRow[],
  visible: ReadonlySet<string>,
  viewerId: string,
): LearnerLeaderboardEntryDto[] {
  return rows.map((row) => ({
    rank: row.rank,
    points: row.points,
    isViewer: row.accountId === viewerId,
    member:
      row.accountId === viewerId || visible.has(row.accountId)
        ? { id: row.publicId, name: row.name, imageUrl: row.imageUrl }
        : null,
  }));
}

async function learnerLeaderboard(
  db: AppDb,
  config: GamificationConfig,
  viewerId: string,
  period: CommunityLeaderboardPeriod,
  limit: number,
  now: Date,
): Promise<LearnerLeaderboardDto> {
  const since = periodSince(config, period, now);
  const rows = await rankedMembers(db, config, since, limit, now, viewerId);
  const top = rows.slice(0, limit);
  const own = rows.find((row) => row.accountId === viewerId);
  const visible = await visibleToMembers(
    db,
    config.community,
    top.map((row) => row.accountId),
  );
  return {
    period,
    since,
    items: learnerLeaderboardEntries(top, visible, viewerId),
    viewer: { rank: own?.rank ?? null, points: own?.points ?? 0 },
  };
}

/** The viewer's active membership of the enabled community. */
async function learnerAccess(
  db: AppDb,
  viewer: GamificationViewer,
  communityId: string,
): Promise<Result<GamificationConfig>> {
  const config = await loadConfig(db, viewer.schoolId, communityId);
  if (!config?.community.enabled) return notFound();
  const [membership] = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, viewer.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, viewer.learnerId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, config.community.publicId),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  if (!membership) return forbidden();
  return { ok: true, value: config };
}

export async function getLearnerCommunityLeaderboard(
  db: AppDb,
  viewer: GamificationViewer,
  communityId: string,
  query: { period: CommunityLeaderboardPeriod; limit: number },
  clock: Clock,
): Promise<Result<LearnerLeaderboardDto>> {
  const access = await learnerAccess(db, viewer, communityId);
  if (!access.ok) return access;
  if (!access.value.enabled) return notFound();
  return {
    ok: true,
    value: await learnerLeaderboard(
      db,
      access.value,
      viewer.learnerId,
      query.period,
      query.limit,
      clock.now(),
    ),
  };
}

// ---------------------------------------------------------------------------
// Streaks
// ---------------------------------------------------------------------------

/** The days (school time zone) on which the member posted, commented or reacted. */
async function activeDays(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  timeZone: string,
  now: Date,
): Promise<string[]> {
  const since = new Date(
    now.getTime() - STREAK_LOOKBACK_DAYS * 86_400_000,
  ).toISOString();
  const result = await db.execute(sql`
    SELECT DISTINCT (x.created_at AT TIME ZONE ${timeZone})::date AS day
    FROM (
      SELECT created_at FROM community_posts
      WHERE school_id = ${schoolId} AND school_account_id = ${schoolAccountId}
        AND deleted_at IS NULL AND created_at >= ${since}::timestamptz
      UNION ALL
      SELECT created_at FROM community_comments
      WHERE school_id = ${schoolId} AND school_account_id = ${schoolAccountId}
        AND deleted_at IS NULL AND created_at >= ${since}::timestamptz
      UNION ALL
      SELECT created_at FROM community_reactions
      WHERE school_id = ${schoolId} AND school_account_id = ${schoolAccountId}
        AND created_at >= ${since}::timestamptz
    ) x`);
  return rowsOf(result).map((row) => dayKey(row.day));
}

export async function memberStreak(
  db: AppDb,
  config: GamificationConfig,
  schoolId: string,
  schoolAccountId: string,
  now: Date,
): Promise<CommunityStreak> {
  const days = await activeDays(db, schoolId, schoolAccountId, config.timeZone, now);
  return communityStreak(days, dayInTimeZone(now, config.timeZone));
}

// ---------------------------------------------------------------------------
// Challenges
// ---------------------------------------------------------------------------

/** How many posts or comments of the member's count toward the challenge. */
export async function challengeProgress(
  db: AppDb,
  challenge: ChallengeRow,
  schoolAccountId: string,
): Promise<number> {
  const posts = schema.communityPosts;
  if (challenge.goal === "posts") {
    const [row] = await db
      .select({ total: count() })
      .from(posts)
      .where(
        and(
          eq(posts.communityId, challenge.communityId),
          eq(posts.schoolAccountId, schoolAccountId),
          isNull(posts.deletedAt),
          sql`${posts.createdAt} >= ${challenge.startsAt.toISOString()}::timestamptz`,
          sql`${posts.createdAt} < ${challenge.endsAt.toISOString()}::timestamptz`,
          challenge.spaceId ? eq(posts.spaceId, challenge.spaceId) : undefined,
        ),
      );
    return num(row?.total);
  }
  const comments = schema.communityComments;
  const [row] = await db
    .select({ total: count() })
    .from(comments)
    .innerJoin(posts, eq(posts.id, comments.postId))
    .where(
      and(
        eq(comments.communityId, challenge.communityId),
        eq(comments.schoolAccountId, schoolAccountId),
        isNull(comments.deletedAt),
        isNull(posts.deletedAt),
        sql`${comments.createdAt} >= ${challenge.startsAt.toISOString()}::timestamptz`,
        sql`${comments.createdAt} < ${challenge.endsAt.toISOString()}::timestamptz`,
        challenge.spaceId ? eq(posts.spaceId, challenge.spaceId) : undefined,
      ),
    );
  return num(row?.total);
}

/**
 * Marks the member's running challenges they have now reached the goal of
 * as completed (once each), awards the bonus while gamification is on, and
 * tells them.
 */
export async function completeChallenges(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  clock: Clock,
  known?: GamificationConfig | null,
): Promise<string[]> {
  const now = clock.now();
  const open = await db
    .select({ challenge: schema.communityChallenges })
    .from(schema.communityChallengeParticipants)
    .innerJoin(
      schema.communityChallenges,
      eq(
        schema.communityChallenges.id,
        schema.communityChallengeParticipants.challengeId,
      ),
    )
    .where(
      and(
        eq(schema.communityChallengeParticipants.schoolId, schoolId),
        eq(schema.communityChallengeParticipants.schoolAccountId, schoolAccountId),
        isNull(schema.communityChallengeParticipants.completedAt),
        sql`${schema.communityChallenges.startsAt} <= ${now.toISOString()}::timestamptz`,
        sql`${schema.communityChallenges.endsAt} > ${now.toISOString()}::timestamptz`,
      ),
    );
  if (open.length === 0) return [];
  const config =
    known === undefined ? await schoolGamificationConfig(db, schoolId) : known;
  const completed: string[] = [];
  for (const { challenge } of open) {
    if ((await challengeProgress(db, challenge, schoolAccountId)) < challenge.goalCount)
      continue;
    const claimed = await db
      .update(schema.communityChallengeParticipants)
      .set({ completedAt: now })
      .where(
        and(
          eq(schema.communityChallengeParticipants.challengeId, challenge.id),
          eq(schema.communityChallengeParticipants.schoolAccountId, schoolAccountId),
          isNull(schema.communityChallengeParticipants.completedAt),
        ),
      )
      .returning({ id: schema.communityChallengeParticipants.id });
    if (claimed.length === 0) continue;
    completed.push(challenge.publicId);
    if (challenge.bonusPoints > 0) {
      await awardCommunityPoints(
        db,
        {
          schoolId,
          schoolAccountId,
          action: "challenge_bonus",
          sourceId: challenge.id,
          points: challenge.bonusPoints,
        },
        clock,
        config,
      );
    }
    const { t } = await schoolLearnerTranslator(db, schoolId);
    await createLearnerNotification(
      db,
      { schoolId, schoolAccountId },
      {
        type: "community_challenge_completed",
        title: t("emails.learnerNotifications.challengeCompletedTitle"),
        body: t("emails.learnerNotifications.challengeCompletedBody", {
          challenge: challenge.title,
        }),
        href: "/dashboard/leaderboard",
      },
      clock,
    );
  }
  return completed;
}

async function spaceNames(db: AppDb, spaceIds: readonly (string | null)[]) {
  const ids = [...new Set(spaceIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map<string, { publicId: string; name: string }>();
  const rows = await db
    .select({
      id: schema.spaces.id,
      publicId: schema.spaces.publicId,
      name: schema.spaces.name,
    })
    .from(schema.spaces)
    .where(inArray(schema.spaces.id, ids));
  return new Map(
    rows.map((row) => [row.id, { publicId: row.publicId, name: row.name }]),
  );
}

async function participationCounts(db: AppDb, challengeIds: readonly string[]) {
  if (challengeIds.length === 0)
    return new Map<string, { participants: number; completions: number }>();
  const rows = await db
    .select({
      challengeId: schema.communityChallengeParticipants.challengeId,
      participants: count(),
      completions: sql<number>`count(${schema.communityChallengeParticipants.completedAt})`,
    })
    .from(schema.communityChallengeParticipants)
    .where(
      inArray(schema.communityChallengeParticipants.challengeId, [...challengeIds]),
    )
    .groupBy(schema.communityChallengeParticipants.challengeId);
  return new Map(
    rows.map((row) => [
      row.challengeId,
      { participants: num(row.participants), completions: num(row.completions) },
    ]),
  );
}

async function challengeDtos(
  db: AppDb,
  rows: readonly ChallengeRow[],
  now: Date,
): Promise<CommunityChallengeDto[]> {
  const spaces = await spaceNames(
    db,
    rows.map((row) => row.spaceId),
  );
  const counts = await participationCounts(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => {
    const space = row.spaceId ? spaces.get(row.spaceId) : undefined;
    const startsAt = serializeDate(row.startsAt);
    const endsAt = serializeDate(row.endsAt);
    return {
      id: row.publicId,
      title: row.title,
      description: row.description,
      startsAt,
      endsAt,
      goal: row.goal,
      goalCount: row.goalCount,
      spaceId: space?.publicId ?? null,
      spaceName: space?.name ?? null,
      bonusPoints: row.bonusPoints,
      status: communityChallengeStatus({ startsAt, endsAt }, now),
      participants: counts.get(row.id)?.participants ?? 0,
      completions: counts.get(row.id)?.completions ?? 0,
      createdAt: serializeDate(row.createdAt),
      updatedAt: serializeDate(row.updatedAt),
    };
  });
}

/** The space's internal id, when it is one of the school's community spaces. */
async function resolveSpace(
  db: AppDb,
  schoolId: string,
  spacePublicId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.spaces.id })
    .from(schema.spaces)
    .where(
      and(
        eq(schema.spaces.schoolId, schoolId),
        eq(schema.spaces.publicId, spacePublicId),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

async function loadChallenge(
  db: AppDb,
  config: GamificationConfig,
  challengeId: string,
) {
  const [row] = await db
    .select()
    .from(schema.communityChallenges)
    .where(
      and(
        eq(schema.communityChallenges.communityId, config.community.id),
        eq(schema.communityChallenges.publicId, challengeId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listCommunityChallenges(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  clock: Clock,
): Promise<Result<{ items: CommunityChallengeDto[] }>> {
  if (!context.tenantId || !context.permissions.has("communities:read"))
    return forbidden();
  const config = await loadConfig(db, context.tenantId, communityId);
  if (!config) return notFound();
  const rows = await db
    .select()
    .from(schema.communityChallenges)
    .where(eq(schema.communityChallenges.communityId, config.community.id))
    .orderBy(
      desc(schema.communityChallenges.startsAt),
      desc(schema.communityChallenges.id),
    )
    .limit(200);
  return { ok: true, value: { items: await challengeDtos(db, rows, clock.now()) } };
}

export type ChallengeInput = {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  goal: CommunityChallengeGoal;
  goalCount: number;
  spaceId?: string | null;
  bonusPoints: number;
};

async function audit(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  action: string,
  resourceId: string,
  clock: Clock,
) {
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId,
    actorId: context.principalId,
    action,
    resourceType: "community_challenge",
    resourceId,
    requestId: context.requestId,
    createdAt: clock.now(),
  });
}

export async function createCommunityChallenge(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  input: ChallengeInput,
  clock: Clock,
): Promise<Result<CommunityChallengeDto>> {
  if (!context.tenantId || !context.permissions.has("communities:write"))
    return forbidden();
  const schoolId = context.tenantId;
  const config = await loadConfig(db, schoolId, communityId);
  if (!config) return notFound();
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(input.endsAt);
  if (endsAt.getTime() <= startsAt.getTime()) return invalid("ends_before_start");
  let spaceId: string | null = null;
  if (input.spaceId) {
    spaceId = await resolveSpace(db, schoolId, input.spaceId);
    if (!spaceId) return invalid("unknown_space");
  }
  const now = clock.now();
  const [row] = await db
    .insert(schema.communityChallenges)
    .values({
      id: uuidv7(clock),
      publicId: createPublicId("chl", clock),
      schoolId,
      communityId: config.community.id,
      title: input.title.trim(),
      description: input.description.trim(),
      startsAt,
      endsAt,
      goal: input.goal,
      goalCount: input.goalCount,
      spaceId,
      bonusPoints: input.bonusPoints,
      createdBy: context.principalId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await audit(
    db,
    context,
    schoolId,
    "community.challenge_created",
    row!.publicId,
    clock,
  );
  const [dto] = await challengeDtos(db, [row!], now);
  return { ok: true, value: dto! };
}

export async function updateCommunityChallenge(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  challengeId: string,
  input: Partial<ChallengeInput>,
  clock: Clock,
): Promise<Result<CommunityChallengeDto>> {
  if (!context.tenantId || !context.permissions.has("communities:write"))
    return forbidden();
  const schoolId = context.tenantId;
  const config = await loadConfig(db, schoolId, communityId);
  if (!config) return notFound();
  const existing = await loadChallenge(db, config, challengeId);
  if (!existing) return notFound();
  const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
  const endsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
  if (endsAt.getTime() <= startsAt.getTime()) return invalid("ends_before_start");
  const updates: Partial<typeof schema.communityChallenges.$inferInsert> = {
    startsAt,
    endsAt,
    updatedAt: clock.now(),
  };
  if (input.title !== undefined) updates.title = input.title.trim();
  if (input.description !== undefined) updates.description = input.description.trim();
  if (input.goal !== undefined) updates.goal = input.goal;
  if (input.goalCount !== undefined) updates.goalCount = input.goalCount;
  if (input.bonusPoints !== undefined) updates.bonusPoints = input.bonusPoints;
  if (input.spaceId !== undefined) {
    if (input.spaceId === null) updates.spaceId = null;
    else {
      const spaceId = await resolveSpace(db, schoolId, input.spaceId);
      if (!spaceId) return invalid("unknown_space");
      updates.spaceId = spaceId;
    }
  }
  const [row] = await db
    .update(schema.communityChallenges)
    .set(updates)
    .where(eq(schema.communityChallenges.id, existing.id))
    .returning();
  await audit(
    db,
    context,
    schoolId,
    "community.challenge_updated",
    existing.publicId,
    clock,
  );
  const [dto] = await challengeDtos(db, [row!], clock.now());
  return { ok: true, value: dto! };
}

export async function deleteCommunityChallenge(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  challengeId: string,
  clock: Clock,
): Promise<Result<{ id: string }>> {
  if (!context.tenantId || !context.permissions.has("communities:write"))
    return forbidden();
  const schoolId = context.tenantId;
  const config = await loadConfig(db, schoolId, communityId);
  if (!config) return notFound();
  const existing = await loadChallenge(db, config, challengeId);
  if (!existing) return notFound();
  await db
    .delete(schema.communityChallenges)
    .where(eq(schema.communityChallenges.id, existing.id));
  await audit(
    db,
    context,
    schoolId,
    "community.challenge_deleted",
    existing.publicId,
    clock,
  );
  return { ok: true, value: { id: existing.publicId } };
}

async function learnerChallengeDtos(
  db: AppDb,
  rows: readonly ChallengeRow[],
  schoolAccountId: string,
  now: Date,
): Promise<LearnerCommunityChallengeDto[]> {
  const base = await challengeDtos(db, rows, now);
  const joined = rows.length
    ? await db
        .select()
        .from(schema.communityChallengeParticipants)
        .where(
          and(
            eq(schema.communityChallengeParticipants.schoolAccountId, schoolAccountId),
            inArray(
              schema.communityChallengeParticipants.challengeId,
              rows.map((row) => row.id),
            ),
          ),
        )
    : [];
  const byChallenge = new Map(joined.map((row) => [row.challengeId, row]));
  return Promise.all(
    rows.map(async (row, index) => {
      const { completions: _c, createdAt: _a, updatedAt: _u, ...dto } = base[index]!;
      const participation = byChallenge.get(row.id);
      return {
        ...dto,
        joined: Boolean(participation),
        progress:
          dto.status === "upcoming"
            ? 0
            : await challengeProgress(db, row, schoolAccountId),
        completedAt: participation?.completedAt
          ? serializeDate(participation.completedAt)
          : null,
      };
    }),
  );
}

/** Challenges running now or starting later, soonest ending first. */
async function openChallenges(db: AppDb, config: GamificationConfig, now: Date) {
  return db
    .select()
    .from(schema.communityChallenges)
    .where(
      and(
        eq(schema.communityChallenges.communityId, config.community.id),
        sql`${schema.communityChallenges.endsAt} > ${now.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(schema.communityChallenges.endsAt), asc(schema.communityChallenges.id))
    .limit(20);
}

async function learnerChallenge(
  db: AppDb,
  config: GamificationConfig,
  viewer: GamificationViewer,
  challengeId: string,
  now: Date,
): Promise<Result<LearnerCommunityChallengeDto>> {
  const row = await loadChallenge(db, config, challengeId);
  if (!row) return notFound();
  const [dto] = await learnerChallengeDtos(db, [row], viewer.learnerId, now);
  return { ok: true, value: dto! };
}

export async function joinLearnerCommunityChallenge(
  db: AppDb,
  viewer: GamificationViewer,
  communityId: string,
  challengeId: string,
  clock: Clock,
): Promise<Result<LearnerCommunityChallengeDto>> {
  const access = await learnerAccess(db, viewer, communityId);
  if (!access.ok) return access;
  const config = access.value;
  if (!config.enabled) return notFound();
  const row = await loadChallenge(db, config, challengeId);
  if (!row) return notFound();
  const now = clock.now();
  if (row.endsAt.getTime() <= now.getTime()) return conflict("challenge_ended");
  await db
    .insert(schema.communityChallengeParticipants)
    .values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      challengeId: row.id,
      schoolAccountId: viewer.learnerId,
      joinedAt: now,
      completedAt: null,
    })
    .onConflictDoNothing();
  // Posts and comments since the start count, so joining late can complete it.
  await completeChallenges(db, viewer.schoolId, viewer.learnerId, clock, config);
  return learnerChallenge(db, config, viewer, challengeId, now);
}

export async function leaveLearnerCommunityChallenge(
  db: AppDb,
  viewer: GamificationViewer,
  communityId: string,
  challengeId: string,
  clock: Clock,
): Promise<Result<LearnerCommunityChallengeDto>> {
  const access = await learnerAccess(db, viewer, communityId);
  if (!access.ok) return access;
  const config = access.value;
  if (!config.enabled) return notFound();
  const row = await loadChallenge(db, config, challengeId);
  if (!row) return notFound();
  const [participation] = await db
    .select()
    .from(schema.communityChallengeParticipants)
    .where(
      and(
        eq(schema.communityChallengeParticipants.challengeId, row.id),
        eq(schema.communityChallengeParticipants.schoolAccountId, viewer.learnerId),
      ),
    )
    .limit(1);
  if (participation?.completedAt) return conflict("challenge_completed");
  if (participation)
    await db
      .delete(schema.communityChallengeParticipants)
      .where(eq(schema.communityChallengeParticipants.id, participation.id));
  return learnerChallenge(db, config, viewer, challengeId, clock.now());
}

// ---------------------------------------------------------------------------
// The member's summary
// ---------------------------------------------------------------------------

async function memberPoints(
  db: AppDb,
  config: GamificationConfig,
  schoolAccountId: string,
  now: Date,
) {
  const today = dayInTimeZone(now, config.timeZone);
  const week = leaderboardPeriodStart("week", today)!;
  const month = leaderboardPeriodStart("month", today)!;
  const [row] = await db
    .select({
      week: sql<number>`coalesce(sum(${ledger.points}) FILTER (WHERE ${ledger.day} >= ${week}::date), 0)`,
      month: sql<number>`coalesce(sum(${ledger.points}) FILTER (WHERE ${ledger.day} >= ${month}::date), 0)`,
      allTime: sql<number>`coalesce(sum(${ledger.points}), 0)`,
    })
    .from(ledger)
    .where(
      and(
        eq(ledger.communityId, config.community.id),
        eq(ledger.schoolAccountId, schoolAccountId),
      ),
    );
  return { week: num(row?.week), month: num(row?.month), allTime: num(row?.allTime) };
}

export async function getLearnerCommunityGamification(
  db: AppDb,
  viewer: GamificationViewer,
  communityId: string,
  clock: Clock,
): Promise<Result<LearnerCommunityGamificationDto>> {
  const access = await learnerAccess(db, viewer, communityId);
  if (!access.ok) return access;
  const config = access.value;
  const base = {
    communityId: config.community.publicId,
    enabled: config.enabled,
    pointValues: config.values,
    reactionPointsDailyCap: config.reactionPointsDailyCap,
  };
  if (!config.enabled) {
    return {
      ok: true,
      value: {
        ...base,
        points: { week: 0, month: 0, allTime: 0 },
        weekRank: null,
        streak: { current: 0, longest: 0, activeToday: false },
        topThisWeek: [],
        challenges: [],
      },
    };
  }
  const now = clock.now();
  const [points, streak, week, challenges] = await Promise.all([
    memberPoints(db, config, viewer.learnerId, now),
    memberStreak(db, config, viewer.schoolId, viewer.learnerId, now),
    learnerLeaderboard(db, config, viewer.learnerId, "week", HOME_TOP_MEMBERS, now),
    openChallenges(db, config, now),
  ]);
  return {
    ok: true,
    value: {
      ...base,
      points,
      weekRank: week.viewer.rank,
      streak,
      topThisWeek: week.items,
      challenges: await learnerChallengeDtos(db, challenges, viewer.learnerId, now),
    },
  };
}
