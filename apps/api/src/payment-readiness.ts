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
  if (override) return true;
  const rows = await db
    .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return paymentSettingsConfigured(
    parseStoredPaymentSettings(rows[0]?.paymentSettingsEncrypted),
  );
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
