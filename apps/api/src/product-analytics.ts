import { and, eq, gte, isNotNull } from "drizzle-orm";
import { createPlatformError, type Clock, type PlatformError } from "@codelitdev/platform";
import * as schema from "./db/schema/index.js";
import type { CourseLitPermission } from "./permissions.js";
import { type OrderBumpActivity, productOrderBumpActivity, productSales } from "./checkout-items.js";
import type { AppDb } from "./types.js";

import {
  type AnalyticsEvent,
  courseCompletionEvents,
  distinctPeopleMetric,
  periodMetric,
  productCustomerRows,
} from "./analytics-metrics.js";
import { type AnalyticsRange, analyticsWindow } from "./analytics-range.js";
import { productTrialStats, type TrialStats } from "./trial-stats.js";

export type { AnalyticsRange };

type Context = {
  tenantId?: string | null;
  permissions: ReadonlySet<CourseLitPermission>;
};

function normalizeCurrency(value: string | null | undefined) {
  const currency = value?.trim().toUpperCase();
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : "USD";
}

function salesMetric(
  events: AnalyticsEvent[],
  currentStart: Date,
  previousStart: Date,
  pointCount: number,
) {
  const current = periodMetric(events, currentStart, previousStart);
  const points = new Map<string, number>();
  const pointStart = new Date(currentStart);
  for (let index = 0; index < pointCount; index += 1) {
    const date = new Date(pointStart);
    date.setUTCDate(date.getUTCDate() + index);
    points.set(date.toISOString().slice(0, 10), 0);
  }
  for (const event of events) {
    if (event.date < currentStart) continue;
    const key = event.date.toISOString().slice(0, 10);
    if (points.has(key)) points.set(key, (points.get(key) ?? 0) + event.value);
  }
  return {
    amountMinor: current.count,
    growth: current.growth,
    points: [...points].map(([date, amountMinor]) => ({ date, amountMinor })),
  };
}

/**
 * The order bump's figures for the period: how often checkout showed the
 * offer, how many learners bought the add-on with the product, and the
 * add-on's share of those payments. Null for a product that has no offer and
 * no order bump activity in either period.
 */
export function orderBumpMetric(
  activity: OrderBumpActivity,
  currentStart: Date,
  previousStart: Date,
) {
  const inWindow = (date: Date) => date >= previousStart;
  if (
    !activity.offered &&
    !activity.shown.some(inWindow) &&
    !activity.taken.some((row) => inWindow(row.date))
  ) {
    return null;
  }
  const shown = activity.shown.filter((date) => date >= currentStart).length;
  const taken = activity.taken.filter((row) => row.date >= currentStart).length;
  const revenue = periodMetric(
    activity.taken.map((row) => ({ date: row.date, value: row.amountMinor })),
    currentStart,
    previousStart,
  );
  return {
    shown,
    taken,
    // A learner can see the offer in one period and pay in the next, so the
    // rate is capped at 100%.
    takeRate: shown === 0 ? null : Math.min(taken / shown, 1),
    revenue: { amountMinor: revenue.count, growth: revenue.growth },
  };
}

export async function getProductAnalytics(
  db: AppDb,
  ctx: Context,
  productPublicId: string,
  range: AnalyticsRange,
  clock: Clock,
): Promise<
  | {
      ok: true;
      value: {
        productId: string;
        range: AnalyticsRange;
        currency: string;
        sales: ReturnType<typeof salesMetric>;
        customers: { count: number; growth: number | null };
        completions: { count: number; growth: number | null };
        downloads: { count: number; growth: number | null };
        orderBump: ReturnType<typeof orderBumpMetric>;
      } & TrialStats;
    }
  | { ok: false; error: PlatformError }
> {
  if (!ctx.tenantId || !ctx.permissions.has("analytics:read")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const products = await db
    .select({ id: schema.products.id, publicId: schema.products.publicId, kind: schema.products.kind })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, ctx.tenantId),
        eq(schema.products.publicId, productPublicId),
      ),
    )
    .limit(1);
  const product = products[0];
  if (!product) return { ok: false, error: createPlatformError("not_found") };

  const school = await db
    .select({ currency: schema.schools.currency, createdAt: schema.schools.createdAt })
    .from(schema.schools)
    .where(eq(schema.schools.id, ctx.tenantId))
    .limit(1);
  const now = clock.now();
  const currency = normalizeCurrency(school[0]?.currency);
  const {
    currentStart: currentPeriodStart,
    previousStart,
    pointCount,
  } = analyticsWindow(range, now, school[0]?.createdAt ?? now);

  const salesRows = await productSales(db, {
    schoolId: ctx.tenantId,
    productIds: [product.id],
    // Only money in the school's currency adds up to its sales figure.
    currency,
    from: previousStart,
  });
  const orderBumpActivity = await productOrderBumpActivity(db, {
    schoolId: ctx.tenantId,
    productId: product.id,
    productPublicId: product.publicId,
    currency,
    from: previousStart,
  });
  // Trials add nothing to sales: `productSales` reads payments only.
  const trials = await productTrialStats(db, {
    schoolId: ctx.tenantId,
    productId: product.id,
    from: currentPeriodStart,
  });
  const customerRows = await productCustomerRows(db, {
    schoolId: ctx.tenantId,
    productPublicId: product.publicId,
    from: previousStart,
  });

  const lessonRows = await db
    .select({ id: schema.lessons.id })
    .from(schema.lessons)
    .where(
      and(
        eq(schema.lessons.schoolId, ctx.tenantId),
        eq(schema.lessons.productId, product.id),
        eq(schema.lessons.status, "published"),
      ),
    );
  const membershipRows = await db
    .select({
      id: schema.learnerMemberships.id,
      personId: schema.learnerMemberships.schoolAccountId,
    })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, ctx.tenantId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, product.publicId),
      ),
    );
  const progressRows = await db
    .select({
      membershipId: schema.lessonProgress.membershipId,
      lessonId: schema.lessonProgress.lessonId,
      completedAt: schema.lessonProgress.completedAt,
    })
    .from(schema.lessonProgress)
    .innerJoin(schema.lessons, eq(schema.lessons.id, schema.lessonProgress.lessonId))
    .where(
      and(
        eq(schema.lessonProgress.schoolId, ctx.tenantId),
        eq(schema.lessons.productId, product.id),
        isNotNull(schema.lessonProgress.completedAt),
      ),
    );
  const downloadRows = await db
    .select({ date: schema.auditEvents.createdAt })
    .from(schema.auditEvents)
    .where(
      and(
        eq(schema.auditEvents.schoolId, ctx.tenantId),
        eq(schema.auditEvents.action, "download.completed"),
        eq(schema.auditEvents.resourceType, "product"),
        eq(schema.auditEvents.resourceId, product.publicId),
        gte(schema.auditEvents.createdAt, previousStart),
      ),
    );

  const completionEvents =
    product.kind === "course"
      ? courseCompletionEvents({
          publishedLessonIds: lessonRows.map((lesson) => lesson.id),
          memberships: membershipRows,
          progress: progressRows,
        })
      : [];

  const downloadEvents: AnalyticsEvent[] =
    product.kind === "download"
      ? downloadRows.map((row) => ({ date: row.date, value: 1 }))
      : [];

  return {
    ok: true,
    value: {
      productId: product.publicId,
      range,
      currency,
      sales: salesMetric(
        salesRows.map((row) => ({ date: row.date, value: row.amountMinor })),
        currentPeriodStart,
        previousStart,
        pointCount,
      ),
      customers: distinctPeopleMetric(customerRows, currentPeriodStart, previousStart),
      completions: periodMetric(completionEvents, currentPeriodStart, previousStart),
      downloads: periodMetric(downloadEvents, currentPeriodStart, previousStart),
      orderBump: orderBumpMetric(orderBumpActivity, currentPeriodStart, previousStart),
      ...trials,
    },
  };
}
