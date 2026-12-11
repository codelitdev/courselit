/**
 * Free-trial figures for the school overview and product analytics: trials
 * that started in the period, how many of those have converted so far, and
 * the conversion rate. A trial adds nothing to sales: revenue comes from
 * payments, and a trial has none until it converts.
 */
import { and, eq, gte, isNotNull } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

export type TrialStats = {
  trialsStarted: number;
  trialsConverted: number;
  /** Converted ÷ started, from 0 to 1; null when none started. */
  trialConversionRate: number | null;
};

/** Counts trials (subscriptions with a trial end) by start and conversion. */
export function trialStats(
  trials: ReadonlyArray<{ trialConvertedAt: Date | null }>,
): TrialStats {
  const trialsStarted = trials.length;
  const trialsConverted = trials.filter(
    (trial) => trial.trialConvertedAt !== null,
  ).length;
  return {
    trialsStarted,
    trialsConverted,
    trialConversionRate: trialsStarted === 0 ? null : trialsConverted / trialsStarted,
  };
}

/**
 * Product trials whose subscription started at or after `from`, for one
 * product or all of a school's products.
 */
async function productTrials(
  db: AppDb,
  input: { schoolId: string; from: Date; productId?: string },
) {
  return db
    .select({ trialConvertedAt: schema.storefrontSubscriptions.trialConvertedAt })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(
        schema.storefrontCheckoutAttempts.id,
        schema.storefrontSubscriptions.checkoutId,
      ),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, input.schoolId),
        input.productId
          ? eq(schema.storefrontCheckoutAttempts.productId, input.productId)
          : undefined,
        isNotNull(schema.storefrontSubscriptions.trialEndsAt),
        gte(schema.storefrontSubscriptions.createdAt, input.from),
      ),
    );
}

async function communityTrials(db: AppDb, input: { schoolId: string; from: Date }) {
  return db
    .select({ trialConvertedAt: schema.communitySubscriptions.trialConvertedAt })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        isNotNull(schema.communitySubscriptions.trialEndsAt),
        gte(schema.communitySubscriptions.createdAt, input.from),
      ),
    );
}

/** Trials of every product and the community, started since `from`. */
export async function schoolTrialStats(
  db: AppDb,
  input: { schoolId: string; from: Date },
): Promise<TrialStats> {
  const [products, communities] = await Promise.all([
    productTrials(db, input),
    communityTrials(db, input),
  ]);
  return trialStats([...products, ...communities]);
}

/** Trials of one product (its row id), started since `from`. */
export async function productTrialStats(
  db: AppDb,
  input: { schoolId: string; productId: string; from: Date },
): Promise<TrialStats> {
  return trialStats(await productTrials(db, input));
}
