import { createHash } from "node:crypto";
import { type Clock, createPlatformError, uuidv7 } from "@codelitdev/platform";
import { and, eq, gte, lt, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { ActivityType, type ActivityType as ActivityTypeValue } from "./activity-types.js";
import {
  distinctPeopleMetric,
  growthPercent,
  type PeriodMetric,
  productCustomerRows,
} from "./analytics-metrics.js";
import { type AnalyticsRange, analyticsWindow } from "./analytics-range.js";
import { productEventForActivity, trackSchoolEvent } from "./product-events.js";
import { schoolRevenueEvents } from "./revenue.js";
import { schoolTrialStats, type TrialStats } from "./trial-stats.js";
import type { AppDb } from "./types.js";

export { ActivityType } from "./activity-types.js";
export type { ActivityType as ActivityTypeValue } from "./activity-types.js";

export type ActivityMetadata = Record<string, unknown>;

export type RecordActivityInput = {
  schoolId: string;
  actorId: string;
  type: ActivityTypeValue;
  entityId?: string | null;
  metadata?: ActivityMetadata;
};

const repeatableTypes = new Set<ActivityTypeValue>([
  ActivityType.NEWSLETTER_SUBSCRIBED,
  ActivityType.NEWSLETTER_UNSUBSCRIBED,
  ActivityType.COMMUNITY_MEMBERSHIP_REQUESTED,
  ActivityType.COMMUNITY_MEMBERSHIP_GRANTED,
  ActivityType.COMMUNITY_JOINED,
  ActivityType.COMMUNITY_LEFT,
]);

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

function dedupeKey(input: RecordActivityInput, id: string): string {
  if (repeatableTypes.has(input.type)) return id;
  const payload = JSON.stringify(
    canonicalize({
      schoolId: input.schoolId,
      actorId: input.actorId,
      type: input.type,
      entityId: input.entityId ?? null,
      metadata: input.metadata ?? {},
    }),
  );
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Record an activity without coupling it to notifications or external jobs.
 * `imported` marks one that happened before the school moved here, which is
 * no new event for product analytics.
 */
export async function recordActivity(
  db: AppDb,
  input: RecordActivityInput,
  clock: Clock,
  options: { imported?: boolean } = {},
): Promise<void> {
  const now = clock.now();
  const id = uuidv7(clock);
  const inserted = await db
    .insert(schema.activities)
    .values({
      id,
      schoolId: input.schoolId,
      actorId: input.actorId,
      type: input.type,
      entityId: input.entityId ?? null,
      metadata: input.metadata ?? {},
      dedupeKey: dedupeKey(input, id),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: schema.activities.dedupeKey })
    .returning({ id: schema.activities.id });
  // A repeat (same dedupe key) is not a new event for product analytics either.
  const event =
    inserted.length && !options.imported ? productEventForActivity(input.type) : null;
  if (event) {
    const metadata = input.metadata ?? {};
    await trackSchoolEvent(db, input.schoolId, {
      event,
      properties: {
        currency: typeof metadata.currency === "string" ? metadata.currency : undefined,
        amount_minor:
          typeof metadata.amountMinor === "number" ? metadata.amountMinor : undefined,
      },
    });
  }
}

export type ActivityRange = AnalyticsRange;

export async function getSchoolOverview(
  db: AppDb,
  schoolId: string,
  range: ActivityRange,
  clock: Clock,
): Promise<
  | { ok: true; value: SchoolOverview }
  | { ok: false; error: ReturnType<typeof createPlatformError> }
> {
  const schools = await db
    .select({
      currency: schema.schools.currency,
      createdAt: schema.schools.createdAt,
      timeZone: schema.schools.timeZone,
    })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!schools[0]) return { ok: false, error: createPlatformError("not_found") };

  const { currentStart, previousStart, end, pointDates, dayOf } = analyticsWindow(
    range,
    clock.now(),
    schools[0].createdAt,
    schools[0].timeZone,
  );
  const rows = await db
    .select({ type: schema.activities.type, metadata: schema.activities.metadata, createdAt: schema.activities.createdAt })
    .from(schema.activities)
    .where(
      and(
        eq(schema.activities.schoolId, schoolId),
        inArray(schema.activities.type, [
          ActivityType.COMMUNITY_JOINED,
          ActivityType.NEWSLETTER_SUBSCRIBED,
        ]),
        gte(schema.activities.createdAt, previousStart),
        lt(schema.activities.createdAt, end),
      ),
    );

  const metric = (type: ActivityTypeValue) => {
    const current = rows
      .filter((row) => row.type === type && row.createdAt >= currentStart)
      .length;
    const previous = rows
      .filter((row) => row.type === type && row.createdAt >= previousStart && row.createdAt < currentStart)
      .length;
    return { count: current, growth: growthPercent(current, previous) };
  };
  // Customers are people with access to a product, free or paid, read from
  // their memberships like each product's dashboard. Activities can't say
  // this: a paid purchase records PURCHASED, not ENROLLED.
  const customers = distinctPeopleMetric(
    await productCustomerRows(db, { schoolId, from: previousStart }),
    currentStart,
    previousStart,
  );

  // Sales are money received, not purchase events: refunds drop out and a
  // payment in an earlier currency isn't added to this one.
  const currency = (schools[0].currency || "USD").toUpperCase();
  const revenue = await schoolRevenueEvents(db, { schoolId, currency, from: previousStart });
  const currentRevenue = revenue
    .filter((event) => event.date >= currentStart)
    .reduce((total, event) => total + event.value, 0);
  const previousRevenue = revenue
    .filter((event) => event.date < currentStart)
    .reduce((total, event) => total + event.value, 0);
  const sales = {
    count: currentRevenue,
    growth: growthPercent(currentRevenue, previousRevenue),
  };
  const points = new Map<string, number>(pointDates.map((date) => [date, 0]));
  for (const event of revenue) {
    if (event.date < currentStart) continue;
    const key = dayOf(event.date);
    if (points.has(key)) points.set(key, (points.get(key) ?? 0) + event.value);
  }
  // Trials add nothing to sales above: revenue comes from payments only.
  const trials = await schoolTrialStats(db, { schoolId, from: currentStart });

  return {
    ok: true,
    value: {
      range,
      currency,
      sales: {
        amountMinor: sales.count,
        growth: sales.growth,
        points: [...points].map(([date, amountMinor]) => ({ date, amountMinor })),
      },
      customers,
      communityMembers: metric(ActivityType.COMMUNITY_JOINED),
      subscribers: metric(ActivityType.NEWSLETTER_SUBSCRIBED),
      ...trials,
    },
  };
}

export type SchoolOverview = {
  range: ActivityRange;
  currency: string;
  sales: {
    amountMinor: number;
    growth: number | null;
    points: Array<{ date: string; amountMinor: number }>;
  };
  customers: PeriodMetric;
  communityMembers: PeriodMetric;
  subscribers: PeriodMetric;
} & TrialStats;

