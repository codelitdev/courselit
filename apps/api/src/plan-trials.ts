/**
 * Free-trial settings on plans: what staff and public plan responses show,
 * the rules a plan's trial must meet when it is saved, and the webhook
 * re-sync when a school turns on its first trial. See
 * docs/trial-period-during-checkouts.md ("Creator: plan settings").
 */
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import {
  type TrialCapability,
  trialCapability,
  trialRefusal,
} from "@courselit/api-contract";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { offeredTrial } from "./learner-trials.js";
import {
  type RegisteredWebhook,
  registerPaymentWebhook,
  WebhookRegistrationError,
} from "./payment-webhooks.js";
import {
  type PaymentProvider,
  parseStoredPaymentSettings,
  type StoredPaymentSettings,
} from "./payments.js";
import type { AppDb } from "./types.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

type TrialPlanRow = Pick<
  typeof schema.storefrontPlans.$inferSelect,
  "kind" | "trialDays" | "trialRequiresPaymentMethod"
>;

/** The trial fields of a plan response. */
export type PlanTrialFields = {
  trialDays: number | null;
  trialRequiresPaymentMethod: boolean;
  trialIssue?: string | null;
};

/** Why checkout can't offer a community plan's trial: it requires approval. */
export const TRIAL_NEEDS_OPEN_COMMUNITY = "trial_needs_open_community";
/** A trial on a plan that isn't a subscription. */
export const TRIAL_NEEDS_SUBSCRIPTION = "trial_needs_subscription";
/** Re-registering the payment webhook for trial events failed. */
export const TRIAL_WEBHOOK_FAILED = "payment_webhook_failed";

/**
 * The trial capability of the school's selected payment provider. `override`
 * is the provider the app was started with (tests and local fakes).
 */
export function capabilityFromSettings(
  encryptedSettings: string | null | undefined,
  override?: PaymentProvider,
): TrialCapability {
  if (override) return override.trials;
  return trialCapability(parseStoredPaymentSettings(encryptedSettings).provider);
}

export async function schoolTrialCapability(
  db: AppDb,
  schoolId: string,
  override?: PaymentProvider,
): Promise<TrialCapability> {
  if (override) return override.trials;
  const rows = await db
    .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return capabilityFromSettings(rows[0]?.paymentSettingsEncrypted);
}

/**
 * Why checkout can't offer this plan's trial now, or null when it can or the
 * plan has none. Shown to staff as a warning on the plan.
 */
export function planTrialIssue(
  plan: TrialPlanRow,
  capability: TrialCapability,
  options: { requiresApproval?: boolean } = {},
): string | null {
  if (plan.kind !== "subscription" || !plan.trialDays) return null;
  if (options.requiresApproval) return TRIAL_NEEDS_OPEN_COMMUNITY;
  return trialRefusal(capability, {
    days: plan.trialDays,
    requirePaymentMethod: plan.trialRequiresPaymentMethod,
  });
}

/** Staff responses: the plan's own setting, plus why it can't be offered. */
export function staffTrialFields(
  plan: TrialPlanRow,
  capability: TrialCapability,
  options: { requiresApproval?: boolean } = {},
): PlanTrialFields {
  return {
    trialDays: plan.kind === "subscription" ? plan.trialDays : null,
    trialRequiresPaymentMethod: plan.trialRequiresPaymentMethod,
    trialIssue: planTrialIssue(plan, capability, options),
  };
}

/** The plan's stored setting, for staff responses that carry no issue. */
export function storedTrialFields(plan: TrialPlanRow): PlanTrialFields {
  return {
    trialDays: plan.kind === "subscription" ? plan.trialDays : null,
    trialRequiresPaymentMethod: plan.trialRequiresPaymentMethod,
  };
}

/** Public responses: the trial checkout offers now, or none. */
export function publicTrialFields(
  plan: TrialPlanRow,
  capability: TrialCapability,
  options: { requiresApproval?: boolean } = {},
): PlanTrialFields {
  const offered = offeredTrial(plan, capability, options);
  return {
    trialDays: offered?.days ?? null,
    trialRequiresPaymentMethod: offered?.requirePaymentMethod ?? true,
  };
}

/** What a create or update asks for. `undefined` keeps the stored value. */
export type PlanTrialInput = {
  trialDays?: number | null;
  trialRequiresPaymentMethod?: boolean;
};

/**
 * The trial a plan is saved with, or why it can't be. A plan that stops being
 * a subscription loses its trial, unless the same request asks for one (then
 * it is refused). An unchanged trial is kept as it is even if the provider
 * can no longer honour it, so other edits still save; staff see `trialIssue`.
 */
export function resolvePlanTrial(
  input: PlanTrialInput,
  options: {
    kind: TrialPlanRow["kind"];
    current: Omit<TrialPlanRow, "kind"> | null;
    capability: TrialCapability;
    requiresApproval?: boolean;
  },
):
  | {
      ok: true;
      value: { trialDays: number | null; trialRequiresPaymentMethod: boolean };
    }
  | { ok: false; error: PlatformError } {
  const current = options.current ?? {
    trialDays: null,
    trialRequiresPaymentMethod: true,
  };
  const trialRequiresPaymentMethod =
    input.trialRequiresPaymentMethod ?? current.trialRequiresPaymentMethod;
  if (options.kind !== "subscription") {
    if (input.trialDays != null)
      return refused("validation_failed", TRIAL_NEEDS_SUBSCRIPTION);
    return { ok: true, value: { trialDays: null, trialRequiresPaymentMethod } };
  }
  const trialDays = input.trialDays === undefined ? current.trialDays : input.trialDays;
  const unchanged =
    trialDays === current.trialDays &&
    trialRequiresPaymentMethod === current.trialRequiresPaymentMethod;
  if (trialDays !== null && !unchanged) {
    if (!Number.isInteger(trialDays) || trialDays < 1) {
      return refused("validation_failed", "trial_days_out_of_range");
    }
    const refusal = trialRefusal(options.capability, {
      days: trialDays,
      requirePaymentMethod: trialRequiresPaymentMethod,
    });
    if (refusal) return refused("validation_failed", refusal);
    if (options.requiresApproval)
      return refused("conflict", TRIAL_NEEDS_OPEN_COMMUNITY);
  }
  return { ok: true, value: { trialDays, trialRequiresPaymentMethod } };
}

function refused(
  code: "validation_failed" | "conflict",
  reason: string,
): { ok: false; error: PlatformError } {
  return { ok: false, error: createPlatformError(code, { safeDetails: { reason } }) };
}

/**
 * Whether saving `trialDays` on this plan turns on the school's first trial:
 * the plan had none, and no other active plan of the school has one.
 */
export async function turnsOnFirstTrial(
  db: AppDb,
  schoolId: string,
  plan: {
    id: string | null;
    trialDaysBefore: number | null;
    trialDaysAfter: number | null;
  },
): Promise<boolean> {
  if (plan.trialDaysAfter === null || plan.trialDaysBefore !== null) return false;
  const others = await db
    .select({ id: schema.storefrontPlans.id })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.status, "active"),
        eq(schema.storefrontPlans.kind, "subscription"),
        isNotNull(schema.storefrontPlans.trialDays),
        ...(plan.id ? [ne(schema.storefrontPlans.id, plan.id)] : []),
      ),
    )
    .limit(1);
  return others.length === 0;
}

type WebhookProvider = NonNullable<StoredPaymentSettings["provider"]>;

/**
 * Whether `latest` still selects the provider and account a webhook was
 * registered with from `registeredWith`: same provider, same API keys.
 */
export function sameProviderAccount(
  registeredWith: StoredPaymentSettings,
  latest: StoredPaymentSettings,
  provider: WebhookProvider,
): boolean {
  if (latest.provider !== provider) return false;
  if (provider === "stripe") {
    return (
      Boolean(latest.stripe?.secretKey) &&
      latest.stripe?.secretKey === registeredWith.stripe?.secretKey
    );
  }
  return (
    Boolean(latest.razorpay?.keyId) &&
    latest.razorpay?.keyId === registeredWith.razorpay?.keyId &&
    latest.razorpay?.keySecret === registeredWith.razorpay?.keySecret
  );
}

/** `settings` with only the provider's webhook fields replaced. */
export function withWebhook(
  settings: StoredPaymentSettings,
  provider: WebhookProvider,
  webhook: RegisteredWebhook,
): StoredPaymentSettings {
  return {
    ...settings,
    [provider]: {
      ...settings[provider],
      webhookSecret: webhook.secret,
      webhookEndpointId: webhook.endpointId,
      webhookUrl: webhook.url,
      webhookError: undefined,
    },
  };
}

/**
 * Registers the school's payment webhook again, so it receives the events
 * trials need (endpoints registered before trials existed don't). Called when
 * the school turns on its first trial. A school with no saved provider (only
 * the app's override, in tests and local fakes) has nothing to re-sync.
 */
export async function resyncWebhookForTrials(
  db: AppDb,
  input: { schoolId: string; actorId: string; requestId: string },
  clock: Clock,
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  const school = (
    await db
      .select({
        publicId: schema.schools.publicId,
        paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted,
      })
      .from(schema.schools)
      .where(eq(schema.schools.id, input.schoolId))
      .limit(1)
  )[0];
  if (!school) return { ok: false, error: createPlatformError("not_found") };
  const settings = parseStoredPaymentSettings(school.paymentSettingsEncrypted);
  const provider = settings.provider;
  if (!provider || !settings[provider]) return { ok: true };
  let webhook: Awaited<ReturnType<typeof registerPaymentWebhook>>;
  try {
    webhook = await registerPaymentWebhook(provider, settings, school.publicId);
  } catch (error) {
    const message =
      error instanceof WebhookRegistrationError
        ? error.message
        : "Couldn't register the webhook.";
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: TRIAL_WEBHOOK_FAILED, provider, message },
      }),
    };
  }
  const now = clock.now();
  // The provider call takes a while, and a payment-settings save can land
  // meanwhile. So the settings are read again under a row lock and only the
  // webhook fields change; if the school has switched provider or account
  // since, the new endpoint isn't written over it.
  await db.transaction(async (tx) => {
    const current = (
      await tx
        .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
        .from(schema.schools)
        .where(eq(schema.schools.id, input.schoolId))
        .for("update")
        .limit(1)
    )[0];
    if (!current) return;
    const latest = parseStoredPaymentSettings(current.paymentSettingsEncrypted);
    if (!sameProviderAccount(settings, latest, provider)) return;
    const next = withWebhook(latest, provider, webhook);
    await tx
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(JSON.stringify(next)),
        updatedAt: now,
      })
      .where(eq(schema.schools.id, input.schoolId));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "school.payment_settings.updated",
      resourceType: "school",
      resourceId: school.publicId,
      requestId: input.requestId,
      createdAt: now,
    });
  });
  return { ok: true };
}

/** Re-syncs the webhook when this save turns on the school's first trial. */
export async function resyncWebhookIfFirstTrial(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    requestId: string;
    planId: string | null;
    trialDaysBefore: number | null;
    trialDaysAfter: number | null;
  },
  clock: Clock,
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  if (
    !(await turnsOnFirstTrial(db, input.schoolId, {
      id: input.planId,
      trialDaysBefore: input.trialDaysBefore,
      trialDaysAfter: input.trialDaysAfter,
    }))
  ) {
    return { ok: true };
  }
  return resyncWebhookForTrials(db, input, clock);
}
