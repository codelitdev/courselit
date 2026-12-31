/**
 * The rule the admin shows before a school sells anything: paid plans need a
 * configured payment provider. Enforced here so REST, MCP and the admin all go
 * through the same check.
 */
import { createPlatformError, type PlatformError } from "@codelitdev/platform";
import {
  hasConfiguredPaymentProvider,
  isPaidPlanKind,
  purchasablePlans,
} from "@courselit/api-contract/payment-readiness";
import { maximumPriceMinor } from "@courselit/api-contract/payment-maximums";
import { minimumChargeMinor } from "@courselit/api-contract/payment-minimums";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  type PaymentProvider,
  parseStoredPaymentSettings,
  providerSettingsDto,
  type StoredPaymentSettings,
} from "./payments.js";
import type { AppDb } from "./types.js";

export { isPaidPlanKind, purchasablePlans };

export const PAYMENT_PROVIDER_REQUIRED = "payment_provider_required";
export const AMOUNT_BELOW_MINIMUM = "amount_below_minimum";
export const AMOUNT_ABOVE_MAXIMUM = "amount_above_maximum";

/** The same rule as the admin: the selected provider has its keys saved. */
export function paymentSettingsConfigured(settings: StoredPaymentSettings): boolean {
  return hasConfiguredPaymentProvider(providerSettingsDto(settings));
}

/**
 * Whether the school can take payments. `override` is the provider the app was
 * started with (tests and local fakes), which always counts as configured.
 */
export async function schoolAcceptsPayments(
  db: AppDb,
  schoolId: string,
  override?: PaymentProvider,
): Promise<boolean> {
  return (await configuredProvider(db, schoolId, override)) !== null;
}

/** The provider the school sells through, or null while none is set up. */
async function configuredProvider(
  db: AppDb,
  schoolId: string,
  override?: PaymentProvider,
): Promise<PaymentProvider["name"] | null> {
  if (override) return override.name;
  const rows = await db
    .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const settings = parseStoredPaymentSettings(rows[0]?.paymentSettingsEncrypted);
  return paymentSettingsConfigured(settings) ? (settings.provider ?? null) : null;
}

type PlanPrice = { kind: string; amountMinor: number };

/**
 * Why the school can't sell a plan at this price, or null when it can: a paid
 * plan needs a payment provider, and a price that provider accepts. A plan
 * whose price isn't changing (`current`) keeps it, so it can still be renamed.
 */
export async function planPriceProblem(
  db: AppDb,
  schoolId: string,
  plan: PlanPrice,
  options: {
    currency: string;
    current?: PlanPrice;
    paymentProviderOverride?: PaymentProvider;
  },
): Promise<PlatformError | null> {
  if (!isPaidPlanKind(plan.kind)) return null;
  const provider = await configuredProvider(
    db,
    schoolId,
    options.paymentProviderOverride,
  );
  if (!provider) return paymentProviderRequiredForPlan();
  const { current, currency } = options;
  if (current?.kind === plan.kind && current.amountMinor === plan.amountMinor) {
    return null;
  }
  const maximum = maximumPriceMinor(provider, currency, plan.kind);
  if (plan.amountMinor > maximum) return amountAboveMaximum(maximum, currency);
  const minimum = minimumChargeMinor(provider, currency);
  if (minimum === null || plan.amountMinor >= minimum) return null;
  return createPlatformError("validation_failed", {
    safeDetails: {
      reason: AMOUNT_BELOW_MINIMUM,
      minimumAmountMinor: minimum,
      currency,
    },
  });
}

/** A price or discount higher than `maximum`, in the currency's minor unit. */
export function amountAboveMaximum(maximum: number, currency: string): PlatformError {
  return createPlatformError("validation_failed", {
    safeDetails: {
      reason: AMOUNT_ABOVE_MAXIMUM,
      maximumAmountMinor: maximum,
      currency,
    },
  });
}

/** A paid plan saved while the school has no payment provider. */
export function paymentProviderRequiredForPlan(): PlatformError {
  return createPlatformError("conflict", {
    safeDetails: { reason: PAYMENT_PROVIDER_REQUIRED },
  });
}

/** Going live with only paid plans while the school has no payment provider. */
export function paymentProviderRequiredToGoLive(): PlatformError {
  return createPlatformError("validation_failed", {
    safeDetails: { reason: PAYMENT_PROVIDER_REQUIRED },
  });
}
