import {
  createPlatformError,
  type Clock,
  type PlatformError,
  type PlatformRequestContext,
} from "@codelitdev/platform";
import type { CommunityAnalytics } from "@courselit/api-contract";
import { and, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { growthPercent, type PeriodMetric } from "./analytics-metrics.js";
import { type AnalyticsRange, analyticsWindow } from "./analytics-range.js";
import { splitAmountByItems } from "./checkout-items.js";
import * as schema from "./db/schema/index.js";
import type { CourseLitPermission } from "./permissions.js";
import { netAmount } from "./revenue.js";
import type { AppDb } from "./types.js";

/**
 * Community analytics for owners (issue #989). Everything is aggregated in
 * SQL; only a few rows per day, week, space or live subscription come back.
 *
 * - Members hold access: an active, payment failed or paused community
 *   membership (plan-included copies aren't community memberships).
 * - A member is active on a day when they posted, commented, reacted, opened
 *   a feed or signed in, as recorded in `community_activity_days`.
 * - Joins and leaves are `community_membership_changes`: a membership
 *   starting or stopping giving access, whatever caused it.
 * - Money is the school's own learner commerce, never platform billing:
 *   community payments in the school's currency, less refunds, and only the
 *   community's share of a checkout that also sold an add-on.
 */

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

const DAY_MS = 86_400_000;
const ACCESS_STATUSES = ["active", "payment_failed", "paused"] as const;
/** Memberships that ever gave access: members now, and those who have left. */
const EVER_MEMBER_STATUSES = [...ACCESS_STATUSES, "expired", "banned"] as const;
const TOP_SPACES = 5;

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

/** A Postgres `date` (or timestamp) as YYYY-MM-DD. */
function dayKey(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(day: string, days: number): string {
  return utcDay(new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS));
}

/** The Monday (UTC) that starts `day`'s week, as Postgres `date_trunc('week')`. */
export function weekStartOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return addDays(day, -sinceMonday);
}

/** Every day from `from` to `to`, both included, each with its count or 0. */
export function dailySeries(
  from: string,
  to: string,
  counts: ReadonlyMap<string, number>,
): Array<{ date: string; count: number }> {
  const points: Array<{ date: string; count: number }> = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    points.push({ date: day, count: counts.get(day) ?? 0 });
  }
  return points;
}

export type WeekCounts = {
  posts: number;
  comments: number;
  joins: number;
  leaves: number;
};

/** Every week touching `from`..`to`, oldest first, each with its counts or 0. */
export function weeklySeries(
  from: string,
  to: string,
  counts: ReadonlyMap<string, Partial<WeekCounts>>,
): Array<{ weekStart: string } & WeekCounts> {
  const weeks: Array<{ weekStart: string } & WeekCounts> = [];
  for (let week = weekStartOf(from); week <= to; week = addDays(week, 7)) {
    const entry = counts.get(week) ?? {};
    weeks.push({
      weekStart: week,
      posts: entry.posts ?? 0,
      comments: entry.comments ?? 0,
      joins: entry.joins ?? 0,
      leaves: entry.leaves ?? 0,
    });
  }
  return weeks;
}

/**
 * Of everyone who was a member during the period (members when it started,
 * plus those who joined in it), the share who left. Null when nobody was.
 */
export function churnRate(input: {
  membersAtStart: number;
  joins: number;
  leaves: number;
}): number | null {
  const base = Math.max(input.membersAtStart, 0) + input.joins;
  if (base <= 0) return null;
  return Number(Math.min(input.leaves / base, 1).toFixed(4));
}

/**
 * What a live subscription brings in per month: the community's line at
 * checkout, less its discount while the discount still applies to the next
 * payment, with a yearly price spread over 12 months.
 */
export function monthlyRecurringMinor(input: {
  amountMinor: number;
  discountAmountMinor: number;
  /** How many payments the discount covers; null when it covers all of them. */
  discountedPayments: number | null;
  paymentsMade: number;
  interval: "month" | "year" | null;
}): number {
  const discounted =
    input.discountedPayments === null || input.paymentsMade < input.discountedPayments;
  const amount = Math.max(
    input.amountMinor - (discounted ? input.discountAmountMinor : 0),
    0,
  );
  return input.interval === "year" ? Math.round(amount / 12) : amount;
}

/** Revenue per member, in whole minor units; null without members. */
export function revenuePerMember(amountMinor: number, members: number): number | null {
  return members > 0 ? Math.round(amountMinor / members) : null;
}

function metric(current: number, previous: number): PeriodMetric {
  return { count: current, growth: growthPercent(current, previous) };
}

export async function getCommunityAnalytics(
  db: AppDb,
  context: AdminContext,
  communityPublicId: string,
  input: { range: AnalyticsRange; planId?: string },
  clock: Clock,
): Promise<Result<CommunityAnalytics>> {
  if (!context.tenantId || !context.permissions.has("analytics:read")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const schoolId = context.tenantId;
  const [community] = await db
    .select({ id: schema.communities.id, publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        or(
          eq(schema.communities.publicId, communityPublicId),
          eq(schema.communities.slug, communityPublicId),
        ),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  if (!community) return { ok: false, error: createPlatformError("not_found") };

  let plan: { id: string; publicId: string } | null = null;
  if (input.planId) {
    [plan = null] = await db
      .select({
        id: schema.storefrontPlans.id,
        publicId: schema.storefrontPlans.publicId,
      })
      .from(schema.storefrontPlans)
      .where(
        and(
          eq(schema.storefrontPlans.schoolId, schoolId),
          eq(schema.storefrontPlans.entityType, "community"),
          eq(schema.storefrontPlans.entityId, community.publicId),
          eq(schema.storefrontPlans.publicId, input.planId),
        ),
      )
      .limit(1);
    if (!plan) return { ok: false, error: createPlatformError("not_found") };
  }

  const [school] = await db
    .select({ currency: schema.schools.currency, createdAt: schema.schools.createdAt })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const now = clock.now();
  const currency = (school?.currency || "USD").trim().toUpperCase();
  const { currentStart, previousStart } = analyticsWindow(
    input.range,
    now,
    school?.createdAt ?? now,
  );
  const today = utcDay(now);
  const currentDay = utcDay(currentStart);
  const previousDay = utcDay(previousStart);
  const monthStart = addDays(today, -29);
  const weekStart = addDays(today, -6);
  const current = currentStart.toISOString();
  const previous = previousStart.toISOString();

  const membershipScope = (statuses: readonly string[]) => sql`
    SELECT m.school_account_id FROM learner_memberships m
    WHERE m.school_id = ${schoolId}
      AND m.entity_type = 'community'
      AND m.entity_id = ${community.publicId}
      AND m.is_included_in_plan = false
      AND m.status IN (${sql.join(
        statuses.map((status) => sql`${status}`),
        sql`, `,
      )})
      ${plan ? sql`AND m.payment_plan_id = ${plan.publicId}` : sql``}`;
  // Posts and comments by anyone (the team's included), or only by members
  // on the plan when filtering by one.
  const authorFilter = (column: SQL) =>
    plan ? sql`AND ${column} IN (${membershipScope(EVER_MEMBER_STATUSES)})` : sql``;

  const contributions = (from: string) => sql`
    SELECT 'post' AS kind, p.created_at, p.space_id, p.school_account_id
    FROM community_posts p
    WHERE p.community_id = ${community.id} AND p.deleted_at IS NULL
      AND p.created_at >= ${from}::timestamptz
      ${authorFilter(sql`p.school_account_id`)}
    UNION ALL
    SELECT 'comment', c.created_at, p.space_id, c.school_account_id
    FROM community_comments c
    INNER JOIN community_posts p ON p.id = c.post_id AND p.deleted_at IS NULL
    WHERE c.community_id = ${community.id} AND c.deleted_at IS NULL
      AND c.created_at >= ${from}::timestamptz
      ${authorFilter(sql`c.school_account_id`)}`;

  const changesScope = sql`
    WHERE school_id = ${schoolId} AND community_id = ${community.publicId}
      ${plan ? sql`AND plan_id = ${plan.publicId}` : sql``}`;

  const activityFrom = previousDay < monthStart ? previousDay : monthStart;
  const [
    activeTotals,
    activeDays,
    contributionTotals,
    contributionWeeks,
    spaces,
    changeTotals,
    changeWeeks,
    members,
  ] = await Promise.all([
    db.execute(sql`
      SELECT
        count(DISTINCT d.school_account_id) FILTER (WHERE d.day >= ${today}::date) AS daily,
        count(DISTINCT d.school_account_id) FILTER (WHERE d.day >= ${weekStart}::date) AS weekly,
        count(DISTINCT d.school_account_id) FILTER (WHERE d.day >= ${monthStart}::date) AS monthly,
        count(DISTINCT d.school_account_id) FILTER (WHERE d.day >= ${currentDay}::date) AS period,
        count(DISTINCT d.school_account_id) FILTER (
          WHERE d.day >= ${previousDay}::date AND d.day < ${currentDay}::date
        ) AS previous
      FROM community_activity_days d
      WHERE d.school_id = ${schoolId} AND d.day >= ${activityFrom}::date
        AND d.school_account_id IN (${membershipScope(EVER_MEMBER_STATUSES)})`),
    db.execute(sql`
      SELECT d.day, count(*) AS count
      FROM community_activity_days d
      WHERE d.school_id = ${schoolId} AND d.day >= ${currentDay}::date
        AND d.school_account_id IN (${membershipScope(EVER_MEMBER_STATUSES)})
      GROUP BY d.day`),
    db.execute(sql`
      SELECT x.kind,
        count(*) FILTER (WHERE x.created_at >= ${current}::timestamptz) AS current,
        count(*) FILTER (WHERE x.created_at < ${current}::timestamptz) AS previous
      FROM (${contributions(previous)}) x
      GROUP BY x.kind`),
    db.execute(sql`
      SELECT x.kind, date_trunc('week', x.created_at AT TIME ZONE 'UTC')::date AS week,
        count(*) AS count
      FROM (${contributions(current)}) x
      GROUP BY x.kind, week`),
    db.execute(sql`
      SELECT s.public_id, s.name,
        count(*) FILTER (WHERE x.kind = 'post') AS posts,
        count(*) FILTER (WHERE x.kind = 'comment') AS comments,
        count(DISTINCT x.school_account_id) AS contributors
      FROM (${contributions(current)}) x
      INNER JOIN spaces s ON s.id = x.space_id AND s.school_id = ${schoolId}
      GROUP BY s.public_id, s.name, s.position
      ORDER BY count(*) DESC, s.position ASC
      LIMIT ${TOP_SPACES}`),
    db.execute(sql`
      SELECT change,
        count(*) FILTER (WHERE occurred_at >= ${current}::timestamptz) AS current,
        count(*) FILTER (
          WHERE occurred_at >= ${previous}::timestamptz AND occurred_at < ${current}::timestamptz
        ) AS previous,
        count(*) FILTER (WHERE occurred_at < ${current}::timestamptz) AS before
      FROM community_membership_changes
      ${changesScope}
      GROUP BY change`),
    db.execute(sql`
      SELECT change, date_trunc('week', occurred_at AT TIME ZONE 'UTC')::date AS week,
        count(*) AS count
      FROM community_membership_changes
      ${changesScope} AND occurred_at >= ${current}::timestamptz
      GROUP BY change, week`),
    db.execute(sql`
      SELECT count(DISTINCT school_account_id) AS count
      FROM (${membershipScope(ACCESS_STATUSES)}) m`),
  ]);

  const totals = rowsOf(activeTotals)[0] ?? {};
  const dayCounts = new Map(
    rowsOf(activeDays).map((row) => [dayKey(row.day), num(row.count)] as const),
  );

  const byKind = new Map(
    rowsOf(contributionTotals).map((row) => [String(row.kind), row]),
  );
  const kindMetric = (kind: string) =>
    metric(num(byKind.get(kind)?.current), num(byKind.get(kind)?.previous));

  const weekCounts = new Map<string, Partial<WeekCounts>>();
  const addWeek = (week: unknown, key: keyof WeekCounts, count: unknown) => {
    const entry = weekCounts.get(dayKey(week)) ?? {};
    entry[key] = (entry[key] ?? 0) + num(count);
    weekCounts.set(dayKey(week), entry);
  };
  for (const row of rowsOf(contributionWeeks)) {
    addWeek(row.week, row.kind === "post" ? "posts" : "comments", row.count);
  }
  for (const row of rowsOf(changeWeeks)) {
    addWeek(row.week, row.change === "joined" ? "joins" : "leaves", row.count);
  }

  const byChange = new Map(
    rowsOf(changeTotals).map((row) => [String(row.change), row]),
  );
  const joins = metric(
    num(byChange.get("joined")?.current),
    num(byChange.get("joined")?.previous),
  );
  const leaves = metric(
    num(byChange.get("left")?.current),
    num(byChange.get("left")?.previous),
  );
  const membersAtStart =
    num(byChange.get("joined")?.before) - num(byChange.get("left")?.before);
  const memberCount = num(rowsOf(members)[0]?.count);

  const [revenue, mrr] = await Promise.all([
    communityRevenue(db, {
      schoolId,
      communityId: community.id,
      planId: plan?.id ?? null,
      currency,
      currentStart,
      previousStart,
    }),
    communityMrr(db, {
      schoolId,
      communityId: community.id,
      planId: plan?.id ?? null,
      currency,
    }),
  ]);

  return {
    ok: true,
    value: {
      communityId: community.publicId,
      range: input.range,
      planId: plan?.publicId ?? null,
      currency,
      members: memberCount,
      activeMembers: {
        daily: num(totals.daily),
        weekly: num(totals.weekly),
        monthly: num(totals.monthly),
        period: metric(num(totals.period), num(totals.previous)),
        points: dailySeries(currentDay, today, dayCounts),
      },
      posts: kindMetric("post"),
      comments: kindMetric("comment"),
      joins,
      leaves,
      churnRate: churnRate({
        membersAtStart,
        joins: joins.count,
        leaves: leaves.count,
      }),
      weeks: weeklySeries(currentDay, today, weekCounts),
      topSpaces: rowsOf(spaces).map((row) => ({
        spaceId: String(row.public_id),
        name: String(row.name),
        posts: num(row.posts),
        comments: num(row.comments),
        contributors: num(row.contributors),
      })),
      revenue: {
        amountMinor: revenue.count,
        growth: revenue.growth,
        perMemberMinor: revenuePerMember(revenue.count, memberCount),
      },
      mrr,
    },
  };
}

/**
 * The community's share of succeeded community payments in `currency`, less
 * refunds, in the period and the one before. A checkout that also sold a
 * product add-on is split across its items, as product analytics does, so the
 * add-on's money stays with the product.
 */
async function communityRevenue(
  db: AppDb,
  input: {
    schoolId: string;
    communityId: string;
    planId: string | null;
    currency: string;
    currentStart: Date;
    previousStart: Date;
  },
): Promise<PeriodMetric> {
  const payments = await db
    .select({
      checkoutId: schema.communityPayments.checkoutId,
      amountMinor: schema.communityPayments.amountMinor,
      refundedAmountMinor: schema.communityPayments.refundedAmountMinor,
      date: schema.communityPayments.occurredAt,
    })
    .from(schema.communityPayments)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.communityCheckoutAttempts.communityId, input.communityId),
        input.planId
          ? eq(schema.communityCheckoutAttempts.planId, input.planId)
          : undefined,
        eq(schema.communityPayments.status, "succeeded"),
        eq(sql`upper(${schema.communityPayments.currency})`, input.currency),
        sql`${schema.communityPayments.occurredAt} >= ${input.previousStart.toISOString()}::timestamptz`,
      ),
    );
  const checkoutIds = [...new Set(payments.map((payment) => payment.checkoutId))];
  const items =
    checkoutIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.checkoutItems)
          .where(inArray(schema.checkoutItems.communityCheckoutId, checkoutIds));
  const itemsByCheckout = new Map<string, typeof items>();
  for (const item of items) {
    const list = itemsByCheckout.get(item.communityCheckoutId!) ?? [];
    list.push(item);
    itemsByCheckout.set(item.communityCheckoutId!, list);
  }
  let currentTotal = 0;
  let previousTotal = 0;
  for (const payment of payments) {
    const lines = itemsByCheckout.get(payment.checkoutId) ?? [];
    // Checkouts from before items were recorded sold only the community.
    const share =
      lines.length === 0
        ? netAmount(payment)
        : splitAmountByItems(netAmount(payment), lines)
            .filter(({ item }) => item.entityType === "community")
            .reduce((total, part) => total + part.amountMinor, 0);
    if (payment.date >= input.currentStart) currentTotal += share;
    else previousTotal += share;
  }
  return metric(currentTotal, previousTotal);
}

/** Monthly recurring revenue of the community's live subscriptions now. */
async function communityMrr(
  db: AppDb,
  input: {
    schoolId: string;
    communityId: string;
    planId: string | null;
    currency: string;
  },
): Promise<{ amountMinor: number; subscriptions: number }> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT
        coalesce(i.amount_minor, pl.amount_minor) AS amount_minor,
        coalesce(i.discount_amount_minor, 0) AS discount_amount_minor,
        a.discounted_payments,
        pl.billing_interval,
        (
          SELECT count(*) FROM community_payments p
          WHERE p.checkout_id = a.id AND p.status IN ('succeeded', 'refunded')
        ) AS payments_made
      FROM community_subscriptions s
      INNER JOIN community_checkout_attempts a ON a.id = s.checkout_id
      INNER JOIN storefront_plans pl ON pl.id = a.plan_id
      LEFT JOIN checkout_items i
        ON i.community_checkout_id = a.id AND i.entity_type = 'community'
      WHERE a.school_id = ${input.schoolId}
        AND a.community_id = ${input.communityId}
        AND s.status IN ('active', 'past_due')
        AND pl.kind = 'subscription'
        AND upper(a.currency) = ${input.currency}
        ${input.planId ? sql`AND a.plan_id = ${input.planId}` : sql``}`),
  );
  let amountMinor = 0;
  for (const row of rows) {
    amountMinor += monthlyRecurringMinor({
      amountMinor: num(row.amount_minor),
      discountAmountMinor: num(row.discount_amount_minor),
      discountedPayments:
        row.discounted_payments === null || row.discounted_payments === undefined
          ? null
          : num(row.discounted_payments),
      paymentsMade: num(row.payments_made),
      interval: row.billing_interval === "year" ? "year" : "month",
    });
  }
  return { amountMinor, subscriptions: rows.length };
}
