import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * Counting rules shared by the school overview and product analytics, so the
 * two dashboards agree on what a customer or a course completion is.
 */

export type AnalyticsEvent = { date: Date; value: number };
export type PeriodMetric = { count: number; growth: number | null };

/**
 * Change from the previous period, in percent. With nothing in the previous
 * period there is no baseline to compare with: null when something happened
 * now (a "new" figure, not "+100%"), and 0 when nothing happened in either.
 */
export function growthPercent(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return Number((((current - previous) / previous) * 100).toFixed(2));
}

/** Sums events in the current period and compares them with the one before. */
export function periodMetric(
  events: readonly AnalyticsEvent[],
  currentStart: Date,
  previousStart: Date,
): PeriodMetric {
  let current = 0;
  let previous = 0;
  for (const event of events) {
    if (event.date >= currentStart) current += event.value;
    else if (event.date >= previousStart) previous += event.value;
  }
  return { count: current, growth: growthPercent(current, previous) };
}

/**
 * Counts each person once per period: someone with two memberships in the
 * period (a direct purchase and a plan-included copy, or two products on the
 * overview) is one customer.
 */
export function distinctPeopleMetric(
  rows: ReadonlyArray<{ personId: string; date: Date }>,
  currentStart: Date,
  previousStart: Date,
): PeriodMetric {
  const current = new Set<string>();
  const previous = new Set<string>();
  for (const row of rows) {
    if (row.date >= currentStart) current.add(row.personId);
    else if (row.date >= previousStart) previous.add(row.personId);
  }
  return { count: current.size, growth: growthPercent(current.size, previous.size) };
}

/**
 * Membership states that make someone a customer. A pending membership is a
 * checkout that hasn't been paid (or an invite not yet accepted) and a
 * rejected one never gave access; everything else did, free or paid.
 */
export const CUSTOMER_MEMBERSHIP_STATUSES = [
  "active",
  "payment_failed",
  "paused",
  "expired",
] as const;

/**
 * Product memberships that make their learner a customer, from `from` on.
 * Without `productPublicId` it covers every product in the school.
 */
export async function productCustomerRows(
  db: AppDb,
  input: { schoolId: string; productPublicId?: string; from: Date },
): Promise<Array<{ personId: string; date: Date }>> {
  const members = await db
    .select({
      personId: schema.learnerMemberships.schoolAccountId,
      date: schema.learnerMemberships.createdAt,
    })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.entityType, "product"),
        input.productPublicId
          ? eq(schema.learnerMemberships.entityId, input.productPublicId)
          : undefined,
        inArray(schema.learnerMemberships.status, [...CUSTOMER_MEMBERSHIP_STATUSES]),
        gte(schema.learnerMemberships.createdAt, input.from),
      ),
    );
  // Erasing a learner deletes their memberships but keeps what they paid for
  // tax law, detached from them. Each such purchase is still a customer, so
  // the owner's numbers don't change when a learner asks to be forgotten.
  // A product can be the item a learner came for or an add-on to another
  // product's or a community's checkout, so look through checkout items.
  const productFilter = input.productPublicId
    ? eq(schema.products.publicId, input.productPublicId)
    : undefined;
  const [storefrontBuyers, communityBuyers] = await Promise.all([
    db
      .selectDistinct({
        checkoutId: schema.storefrontCheckoutAttempts.id,
        completedAt: schema.storefrontCheckoutAttempts.completedAt,
      })
      .from(schema.checkoutItems)
      .innerJoin(
        schema.storefrontCheckoutAttempts,
        eq(
          schema.storefrontCheckoutAttempts.id,
          schema.checkoutItems.storefrontCheckoutId,
        ),
      )
      .innerJoin(
        schema.products,
        eq(schema.products.id, schema.checkoutItems.productId),
      )
      .where(
        and(
          eq(schema.storefrontCheckoutAttempts.schoolId, input.schoolId),
          productFilter,
          isNull(schema.storefrontCheckoutAttempts.schoolAccountId),
          eq(schema.storefrontCheckoutAttempts.status, "paid"),
          isNotNull(schema.storefrontCheckoutAttempts.completedAt),
          gte(schema.storefrontCheckoutAttempts.completedAt, input.from),
        ),
      ),
    db
      .selectDistinct({
        checkoutId: schema.communityCheckoutAttempts.id,
        completedAt: schema.communityCheckoutAttempts.completedAt,
      })
      .from(schema.checkoutItems)
      .innerJoin(
        schema.communityCheckoutAttempts,
        eq(
          schema.communityCheckoutAttempts.id,
          schema.checkoutItems.communityCheckoutId,
        ),
      )
      .innerJoin(
        schema.products,
        eq(schema.products.id, schema.checkoutItems.productId),
      )
      .where(
        and(
          eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
          productFilter,
          isNull(schema.communityCheckoutAttempts.schoolAccountId),
          eq(schema.communityCheckoutAttempts.status, "paid"),
          isNotNull(schema.communityCheckoutAttempts.completedAt),
          gte(schema.communityCheckoutAttempts.completedAt, input.from),
        ),
      ),
  ]);
  const erasedBuyers = [...storefrontBuyers, ...communityBuyers];
  return [
    ...members,
    ...erasedBuyers.map((row) => ({
      personId: `erased:${row.checkoutId}`,
      date: row.completedAt as Date,
    })),
  ];
}

/**
 * One completion per person who has finished every published lesson of a
 * course (the rule that issues the certificate), dated when they finished
 * the last of them. Draft lessons don't count: learners can't see them.
 * `recorded` holds what was saved when someone finished (their completion
 * activity, their certificate), so they still count after the course gains
 * lessons.
 */
export function courseCompletionEvents(input: {
  publishedLessonIds: readonly string[];
  memberships: ReadonlyArray<{ id: string; personId: string }>;
  progress: ReadonlyArray<{
    membershipId: string;
    lessonId: string;
    completedAt: Date | null;
  }>;
  recorded?: ReadonlyArray<{ personId: string; finishedAt: Date }>;
}): AnalyticsEvent[] {
  const published = new Set(input.publishedLessonIds);
  const byMembership = new Map<string, Map<string, Date>>();
  for (const row of input.progress) {
    if (!row.completedAt || !published.has(row.lessonId)) continue;
    const lessons = byMembership.get(row.membershipId) ?? new Map<string, Date>();
    const known = lessons.get(row.lessonId);
    if (!known || row.completedAt < known) lessons.set(row.lessonId, row.completedAt);
    byMembership.set(row.membershipId, lessons);
  }
  const completedAtByPerson = new Map<string, Date>();
  const addCompletion = (personId: string, finishedAt: Date) => {
    const earlier = completedAtByPerson.get(personId);
    if (!earlier || finishedAt < earlier) completedAtByPerson.set(personId, finishedAt);
  };
  for (const row of input.recorded ?? []) addCompletion(row.personId, row.finishedAt);
  for (const membership of input.memberships) {
    const lessons = byMembership.get(membership.id);
    if (published.size === 0 || !lessons || lessons.size < published.size) continue;
    let finishedAt: Date | null = null;
    for (const date of lessons.values()) {
      if (!finishedAt || date > finishedAt) finishedAt = date;
    }
    if (finishedAt) addCompletion(membership.personId, finishedAt);
  }
  return [...completedAtByPerson.values()].map((date) => ({ date, value: 1 }));
}
