import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { majorToMinor, minorToMajor, priceDecimals } from "@courselit/api-contract/money";
import { MAX_AMOUNT_MINOR } from "@courselit/api-contract/payment-maximums";
import { and, asc, eq, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  amountAboveMaximum,
  isPaidPlanKind,
  planPriceProblem,
  purchasablePlans,
  schoolAcceptsPayments,
} from "./payment-readiness.js";
import { withOrderBumps } from "./checkout-offers.js";
import type { PaymentProvider } from "./payments.js";
import type { CourseLitPermission } from "./permissions.js";
import {
  capabilityFromSettings,
  type PlanTrialFields,
  publicTrialFields,
  resolvePlanTrial,
  resyncWebhookIfFirstTrial,
  schoolTrialCapability,
  staffTrialFields,
  storedTrialFields,
} from "./plan-trials.js";
import type { AppDb } from "./types.js";

export type StorefrontContext = {
  tenantId: string | null;
  principalId: string;
  requestId: string;
  permissions: ReadonlySet<CourseLitPermission>;
};

export type SourcePlanType = "free" | "onetime" | "emi" | "subscription";
type TargetPlanKind = "free" | "one_time" | "subscription" | "installment";

export type StorefrontPlanDto = {
  id: string;
  schoolId: string;
  productId: string;
  name: string;
  description: string;
  includesAllProducts: boolean;
  includedProducts: string[];
  providerProductId: string | null;
  type: SourcePlanType;
  kind: TargetPlanKind;
  currency: string;
  oneTimeAmount: number | null;
  emiAmount: number | null;
  emiTotalInstallments: number | null;
  subscriptionMonthlyAmount: number | null;
  subscriptionYearlyAmount: number | null;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  status: "active" | "archived";
  isDefault: boolean;
  trialDays: number | null;
  trialRequiresPaymentMethod: boolean;
  trialIssue?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PlanInput = {
  name: string;
  description?: string;
  includedProducts?: string[];
  /** Community plans only: every published product, now and later. */
  includesAllProducts?: boolean;
  type?: SourcePlanType;
  kind?: TargetPlanKind;
  oneTimeAmount?: number | null;
  emiAmount?: number | null;
  emiTotalInstallments?: number | null;
  subscriptionMonthlyAmount?: number | null;
  subscriptionYearlyAmount?: number | null;
  amountMinor?: number;
  billingInterval?: "month" | "year" | null;
  installmentCount?: number | null;
  providerProductId?: string | null;
  /** Subscription plans only: days of free trial, or null for none. */
  trialDays?: number | null;
  trialRequiresPaymentMethod?: boolean;
};

type CreatePlanInput = PlanInput;

export type NormalizedPlan = {
  type: SourcePlanType;
  kind: TargetPlanKind;
  oneTimeAmount: number | null;
  emiAmount: number | null;
  emiTotalInstallments: number | null;
  subscriptionMonthlyAmount: number | null;
  subscriptionYearlyAmount: number | null;
  amountMinor: number;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
};

function forbidden(): { ok: false; error: PlatformError } {
  return { ok: false, error: createPlatformError("forbidden") };
}

export function normalizeSchoolCurrency(value: string | null | undefined): string {
  const currency = value?.trim().toUpperCase();
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : "USD";
}

// A product's plans are part of the product, not the website.
function canRead(ctx: StorefrontContext): boolean {
  return Boolean(ctx.tenantId && ctx.permissions.has("products:read"));
}

function canWrite(ctx: StorefrontContext): boolean {
  return Boolean(ctx.tenantId && ctx.permissions.has("products:write"));
}

export function sourceTypeForKind(kind: TargetPlanKind): SourcePlanType {
  switch (kind) {
    case "one_time":
      return "onetime";
    case "installment":
      return "emi";
    default:
      return kind;
  }
}

export function kindForSourceType(type: SourcePlanType): TargetPlanKind {
  switch (type) {
    case "onetime":
      return "one_time";
    case "emi":
      return "installment";
    default:
      return type;
  }
}

/**
 * A price in major units as an integer in the school currency's minor unit,
 * or null when it is negative, too large, or has more decimals than the
 * currency can be charged in (¥10.5, $10.555).
 */
function majorAmountToMinor(value: number, currency: string): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  const scaled = value * 10 ** priceDecimals(currency);
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return null;
  return majorToMinor(value, currency);
}

function minorAmountToMajor(value: number, currency: string): number {
  return minorToMajor(value, currency);
}

export function sourceAmountsForRow(
  row: Pick<
    typeof schema.storefrontPlans.$inferSelect,
    | "kind"
    | "amountMinor"
    | "oneTimeAmount"
    | "emiAmount"
    | "emiTotalInstallments"
    | "subscriptionMonthlyAmount"
    | "subscriptionYearlyAmount"
    | "billingInterval"
    | "installmentCount"
  >,
  currency: string,
) {
  const type = sourceTypeForKind(row.kind);
  const fallback = minorAmountToMajor(row.amountMinor, currency);
  return {
    oneTimeAmount: row.oneTimeAmount ?? (type === "onetime" ? fallback : null),
    emiAmount: row.emiAmount ?? (type === "emi" ? fallback : null),
    emiTotalInstallments:
      row.emiTotalInstallments ?? (type === "emi" ? row.installmentCount : null),
    subscriptionMonthlyAmount:
      row.subscriptionMonthlyAmount ??
      (type === "subscription" && row.billingInterval === "month" ? fallback : null),
    subscriptionYearlyAmount:
      row.subscriptionYearlyAmount ??
      (type === "subscription" && row.billingInterval === "year" ? fallback : null),
  };
}

/**
 * Return the amount used by the payment adapter while honoring the source
 * PaymentPlan fields first. `amountMinor` is retained only as the normalized
 * fallback for rows created before source amount columns were introduced.
 */
export function amountMinorForPlan(
  row: Pick<
    typeof schema.storefrontPlans.$inferSelect,
    | "kind"
    | "amountMinor"
    | "oneTimeAmount"
    | "emiAmount"
    | "emiTotalInstallments"
    | "subscriptionMonthlyAmount"
    | "subscriptionYearlyAmount"
    | "billingInterval"
    | "installmentCount"
  >,
  currency: string,
): number {
  const amounts = sourceAmountsForRow(row, currency);
  const sourceAmount =
    row.kind === "one_time"
      ? amounts.oneTimeAmount
      : row.kind === "installment"
        ? amounts.emiAmount
        : row.kind === "subscription"
          ? (amounts.subscriptionMonthlyAmount ?? amounts.subscriptionYearlyAmount)
          : 0;
  const normalized =
    sourceAmount === null ? null : majorAmountToMinor(sourceAmount, currency);
  return normalized ?? row.amountMinor;
}

function planToDto(
  row: typeof schema.storefrontPlans.$inferSelect,
  publicSchoolId: string,
  publicProductId: string,
  currency: string,
  trial: PlanTrialFields = storedTrialFields(row),
): StorefrontPlanDto {
  const sourceType = sourceTypeForKind(row.kind);
  const sourceAmounts = sourceAmountsForRow(row, currency);
  return {
    id: row.publicId,
    schoolId: publicSchoolId,
    productId: publicProductId,
    name: row.name,
    description: row.description,
    includesAllProducts: row.includesAllProducts,
    includedProducts: row.includedProducts,
    providerProductId: row.providerProductId,
    type: sourceType,
    kind: row.kind,
    currency,
    ...sourceAmounts,
    // What checkout charges, in the school currency's minor unit.
    amountMinor: amountMinorForPlan(row, currency),
    billingInterval: row.billingInterval,
    installmentCount: row.installmentCount,
    status: row.status,
    isDefault: row.isDefault,
    ...trial,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function invalidPlan(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("validation_failed", {
      safeDetails: { reason },
    }),
  };
}

function normalizePlanInput(
  input: PlanInput,
  currency: string,
): { ok: true; value: NormalizedPlan } | { ok: false; error: PlatformError } {
  const type = input.type ?? (input.kind ? sourceTypeForKind(input.kind) : null);
  if (!type) return invalidPlan("invalid_plan_type");
  if (input.type && input.kind && kindForSourceType(input.type) !== input.kind) {
    return invalidPlan("invalid_plan_shape");
  }
  if (
    input.amountMinor !== undefined &&
    (!Number.isInteger(input.amountMinor) || input.amountMinor < 0)
  ) {
    return invalidPlan("invalid_amount");
  }

  // Too large to work with at all. `planPriceProblem` checks the exact limit,
  // so a plan imported with a price above it can still be renamed.
  if (
    (input.amountMinor !== undefined && !Number.isSafeInteger(input.amountMinor)) ||
    [
      input.oneTimeAmount,
      input.emiAmount,
      input.subscriptionMonthlyAmount,
      input.subscriptionYearlyAmount,
    ].some((value) => value != null && value > 0 && majorToMinor(value, currency) === null)
  ) {
    return { ok: false, error: amountAboveMaximum(MAX_AMOUNT_MINOR, currency) };
  }

  const amountFromMinor =
    input.amountMinor === undefined
      ? null
      : minorAmountToMajor(input.amountMinor, currency);
  const amountMinor = (value: number | null | undefined) => {
    if (value !== undefined && value !== null) return majorAmountToMinor(value, currency);
    return input.amountMinor ?? null;
  };

  if (type === "free") {
    if (
      (input.amountMinor !== undefined && input.amountMinor !== 0) ||
      (input.oneTimeAmount != null && input.oneTimeAmount !== 0) ||
      (input.emiAmount != null && input.emiAmount !== 0) ||
      (input.subscriptionMonthlyAmount != null &&
        input.subscriptionMonthlyAmount !== 0) ||
      (input.subscriptionYearlyAmount != null &&
        input.subscriptionYearlyAmount !== 0) ||
      input.billingInterval ||
      input.installmentCount != null ||
      input.emiTotalInstallments != null
    ) {
      return invalidPlan("invalid_plan_shape");
    }
    return {
      ok: true,
      value: {
        type,
        kind: "free",
        oneTimeAmount: null,
        emiAmount: null,
        emiTotalInstallments: null,
        subscriptionMonthlyAmount: null,
        subscriptionYearlyAmount: null,
        amountMinor: 0,
        billingInterval: null,
        installmentCount: null,
      },
    };
  }

  if (type === "onetime") {
    const oneTimeAmount =
      input.oneTimeAmount != null ? input.oneTimeAmount : amountFromMinor;
    const normalizedMinor = amountMinor(oneTimeAmount);
    if (normalizedMinor === null || normalizedMinor <= 0) {
      return invalidPlan("invalid_plan_shape");
    }
    if (input.billingInterval || input.installmentCount != null) {
      return invalidPlan("invalid_plan_shape");
    }
    return {
      ok: true,
      value: {
        type,
        kind: "one_time",
        oneTimeAmount: oneTimeAmount ?? null,
        emiAmount: null,
        emiTotalInstallments: null,
        subscriptionMonthlyAmount: null,
        subscriptionYearlyAmount: null,
        amountMinor: normalizedMinor,
        billingInterval: null,
        installmentCount: null,
      },
    };
  }

  if (type === "emi") {
    const emiAmount = input.emiAmount != null ? input.emiAmount : amountFromMinor;
    const installments =
      input.emiTotalInstallments != null
        ? input.emiTotalInstallments
        : input.installmentCount;
    const normalizedMinor = amountMinor(emiAmount);
    if (
      normalizedMinor === null ||
      normalizedMinor <= 0 ||
      !Number.isInteger(installments) ||
      installments! < 2 ||
      installments! > 60
    ) {
      return invalidPlan("invalid_plan_shape");
    }
    return {
      ok: true,
      value: {
        type,
        kind: "installment",
        oneTimeAmount: null,
        emiAmount: emiAmount ?? null,
        emiTotalInstallments: installments!,
        subscriptionMonthlyAmount: null,
        subscriptionYearlyAmount: null,
        amountMinor: normalizedMinor,
        // The target checkout adapter historically exposed an interval for
        // installment plans. Keep its default while the source model remains
        // the authority for the EMI amount/count fields.
        billingInterval: input.billingInterval ?? "month",
        installmentCount: installments!,
      },
    };
  }

  const monthly =
    input.subscriptionMonthlyAmount != null
      ? input.subscriptionMonthlyAmount
      : input.billingInterval === "month"
        ? amountFromMinor
        : null;
  const yearly =
    input.subscriptionYearlyAmount != null
      ? input.subscriptionYearlyAmount
      : input.billingInterval === "year"
        ? amountFromMinor
        : null;
  const monthlyMinor = monthly == null ? null : majorAmountToMinor(monthly, currency);
  const yearlyMinor = yearly == null ? null : majorAmountToMinor(yearly, currency);
  const monthlyValid = monthlyMinor !== null && monthlyMinor > 0;
  const yearlyValid = yearlyMinor !== null && yearlyMinor > 0;
  if (monthlyValid === yearlyValid || input.installmentCount != null) {
    return invalidPlan("invalid_plan_shape");
  }
  return {
    ok: true,
    value: {
      type,
      kind: "subscription",
      oneTimeAmount: null,
      emiAmount: null,
      emiTotalInstallments: null,
      subscriptionMonthlyAmount: monthlyValid ? monthly! : null,
      subscriptionYearlyAmount: yearlyValid ? yearly! : null,
      amountMinor: monthlyValid ? monthlyMinor! : yearlyMinor!,
      billingInterval: monthlyValid ? "month" : "year",
      installmentCount: null,
    },
  };
}

type PlanPriceFields = Pick<
  PlanInput,
  | "oneTimeAmount"
  | "emiAmount"
  | "emiTotalInstallments"
  | "subscriptionMonthlyAmount"
  | "subscriptionYearlyAmount"
  | "amountMinor"
  | "billingInterval"
  | "installmentCount"
>;

/**
 * The price fields of an updated plan: those sent, filled in with the plan's
 * own when its type stays the same. The major-unit fields win over
 * `amountMinor` and `installmentCount`, so the plan's own major-unit value is
 * left out when only the alternative was sent; otherwise the change would be
 * dropped without a word (#1378).
 */
export function mergePlanPrice(
  input: PlanPriceFields,
  plan: Parameters<typeof sourceAmountsForRow>[0],
  nextType: SourcePlanType,
  currency: string,
): { ok: true; value: PlanPriceFields } | { ok: false; error: PlatformError } {
  if (nextType !== sourceTypeForKind(plan.kind)) {
    return {
      ok: true,
      value: {
        ...input,
        billingInterval: input.billingInterval ?? null,
        installmentCount: input.installmentCount ?? null,
      },
    };
  }
  const current = sourceAmountsForRow(plan, currency);
  const currentInterval =
    plan.billingInterval ?? (current.subscriptionYearlyAmount !== null ? "year" : "month");
  const interval = input.billingInterval ?? currentInterval;
  const sentMinor = input.amountMinor !== undefined;
  if (
    nextType === "subscription" &&
    interval !== currentInterval &&
    !sentMinor &&
    input.subscriptionMonthlyAmount == null &&
    input.subscriptionYearlyAmount == null
  ) {
    // A month's price is never taken for a year's, or the other way round.
    return invalidPlan("amount_required_for_billing_interval");
  }
  const keep = <T>(sent: T | undefined, own: T, replaced: boolean) =>
    sent !== undefined ? sent : replaced ? undefined : own;
  const intervalChanges = interval !== currentInterval;
  return {
    ok: true,
    value: {
      oneTimeAmount: keep(input.oneTimeAmount, current.oneTimeAmount, sentMinor),
      emiAmount: keep(input.emiAmount, current.emiAmount, sentMinor),
      emiTotalInstallments: keep(
        input.emiTotalInstallments,
        current.emiTotalInstallments,
        input.installmentCount != null,
      ),
      subscriptionMonthlyAmount: keep(
        input.subscriptionMonthlyAmount,
        current.subscriptionMonthlyAmount,
        sentMinor || intervalChanges,
      ),
      subscriptionYearlyAmount: keep(
        input.subscriptionYearlyAmount,
        current.subscriptionYearlyAmount,
        sentMinor || intervalChanges,
      ),
      amountMinor: input.amountMinor,
      billingInterval:
        nextType === "subscription"
          ? interval
          : input.billingInterval !== undefined
            ? input.billingInterval
            : plan.billingInterval,
      installmentCount:
        input.installmentCount !== undefined
          ? input.installmentCount
          : plan.installmentCount,
    },
  };
}

export function validatePlan(
  input: PlanInput,
  options: { currency: string; allowIncludedProducts?: boolean },
): { ok: true; value: NormalizedPlan } | { ok: false; error: PlatformError } {
  const name = input.name.trim();
  if (!name || name.length > 200) {
    return invalidPlan("invalid_plan_name");
  }
  if (input.description !== undefined && input.description.length > 2_000) {
    return invalidPlan("invalid_plan_description");
  }
  if (
    !options.allowIncludedProducts &&
    (input.includedProducts?.length || input.includesAllProducts)
  ) {
    return invalidPlan("included_products_not_allowed");
  }
  if (
    input.includedProducts?.some(
      (productId) => typeof productId !== "string" || !productId.trim(),
    )
  ) {
    return invalidPlan("invalid_included_products");
  }
  if (
    input.providerProductId !== undefined &&
    input.providerProductId !== null &&
    (!input.providerProductId.trim() || input.providerProductId.trim().length > 200)
  ) {
    return invalidPlan("invalid_provider_product_id");
  }
  return normalizePlanInput(input, options.currency);
}

function duplicatePlanError(): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "duplicate_payment_plan" },
    }),
  };
}

/**
 * A lead magnet gives its product away through its one free plan and stops
 * taking sign-ups when that changes, so the switch has to go off first.
 */
function leadMagnetPlanError(): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "lead_magnet_needs_only_free_plan" },
    }),
  };
}

function isDuplicatePlan(
  candidate: NormalizedPlan,
  existing: typeof schema.storefrontPlans.$inferSelect,
  currency: string,
  currentPlanId?: string,
): boolean {
  if (currentPlanId && existing.id === currentPlanId) return false;
  if (
    existing.status !== "active" ||
    sourceTypeForKind(existing.kind) !== candidate.type
  ) {
    return false;
  }
  if (candidate.type !== "subscription") return true;
  const existingAmounts = sourceAmountsForRow(existing, currency);
  return candidate.subscriptionMonthlyAmount !== null
    ? existingAmounts.subscriptionMonthlyAmount !== null
    : existingAmounts.subscriptionYearlyAmount !== null;
}

async function loadProduct(db: AppDb, schoolId: string, productPublicId: string) {
  const rows = await db
    .select()
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, schoolId),
        or(
          eq(schema.products.publicId, productPublicId),
          eq(schema.products.slug, productPublicId),
        ),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function loadSchoolCurrency(db: AppDb, schoolId: string): Promise<string> {
  const rows = await db
    .select({ currency: schema.schools.currency })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return normalizeSchoolCurrency(rows[0]?.currency);
}

export async function listPlans(
  db: AppDb,
  ctx: StorefrontContext,
  publicSchoolId: string,
  productPublicId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: StorefrontPlanDto[] } | { ok: false; error: PlatformError }
> {
  if (!canRead(ctx)) return forbidden();
  const product = await loadProduct(db, ctx.tenantId!, productPublicId);
  if (!product) return { ok: false, error: createPlatformError("not_found") };
  const currency = await loadSchoolCurrency(db, ctx.tenantId!);
  const rows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, ctx.tenantId!),
        eq(schema.storefrontPlans.entityType, "product"),
        eq(schema.storefrontPlans.entityId, product.publicId),
      ),
    )
    .orderBy(asc(schema.storefrontPlans.createdAt));
  const capability = await schoolTrialCapability(
    db,
    ctx.tenantId!,
    paymentProviderOverride,
  );
  return {
    ok: true,
    value: await withOrderBumps(
      db,
      ctx.tenantId!,
      rows,
      rows.map((row) =>
        planToDto(
          row,
          publicSchoolId,
          product.publicId,
          currency,
          staffTrialFields(row, capability),
        ),
      ),
      currency,
    ),
  };
}

export async function listPublicPlans(
  db: AppDb,
  school: { schoolId: string; publicId: string; currency: string },
  productPublicId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: StorefrontPlanDto[] } | { ok: false; error: PlatformError }
> {
  const product = await loadProduct(db, school.schoolId, productPublicId);
  if (product?.status !== "published") {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const currency = normalizeSchoolCurrency(school.currency);
  const rows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, school.schoolId),
        eq(schema.storefrontPlans.entityType, "product"),
        eq(schema.storefrontPlans.entityId, product.publicId),
        eq(schema.storefrontPlans.status, "active"),
      ),
    )
    .orderBy(asc(schema.storefrontPlans.createdAt));
  // Paid plans can't be bought while the school has no payment provider, so
  // the sales page never offers them.
  const purchasable = purchasablePlans(
    rows,
    await schoolAcceptsPayments(db, school.schoolId, paymentProviderOverride),
  );
  // Visitors see the trial checkout offers now, not one it would drop.
  const capability = await schoolTrialCapability(
    db,
    school.schoolId,
    paymentProviderOverride,
  );
  return {
    ok: true,
    value: purchasable.map((row) =>
      planToDto(
        row,
        school.publicId,
        product.publicId,
        currency,
        publicTrialFields(row, capability),
      ),
    ),
  };
}

export async function createPlan(
  db: AppDb,
  ctx: StorefrontContext,
  publicSchoolId: string,
  productPublicId: string,
  input: CreatePlanInput,
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: StorefrontPlanDto } | { ok: false; error: PlatformError }
> {
  if (!canWrite(ctx)) return forbidden();
  const product = await loadProduct(db, ctx.tenantId!, productPublicId);
  if (!product) return { ok: false, error: createPlatformError("not_found") };
  const currency = await loadSchoolCurrency(db, ctx.tenantId!);
  const checked = validatePlan(input, { currency });
  if (!checked.ok) return checked;
  const priceProblem = await planPriceProblem(db, ctx.tenantId!, checked.value, {
    currency,
    paymentProviderOverride,
  });
  if (priceProblem) return { ok: false, error: priceProblem };
  const trial = resolvePlanTrial(input, {
    kind: checked.value.kind,
    current: null,
    capability: await schoolTrialCapability(db, ctx.tenantId!, paymentProviderOverride),
  });
  if (!trial.ok) return trial;
  const resynced = await resyncWebhookIfFirstTrial(
    db,
    {
      schoolId: ctx.tenantId!,
      actorId: ctx.principalId,
      requestId: ctx.requestId,
      planId: null,
      trialDaysBefore: null,
      trialDaysAfter: trial.value.trialDays,
    },
    clock,
  );
  if (!resynced.ok) return resynced;
  const now = clock.now();
  try {
    return await db.transaction(async (tx) => {
      // Locked, so plans created at once see each other: the second of two
      // identical plans is a duplicate, and only the first becomes the default.
      await tx
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(eq(schema.products.id, product.id))
        .for("no key update");
      const defaults = await tx
        .select({ id: schema.storefrontPlans.id })
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.entityType, "product"),
            eq(schema.storefrontPlans.entityId, product.publicId),
            eq(schema.storefrontPlans.status, "active"),
            eq(schema.storefrontPlans.isDefault, true),
          ),
        )
        .limit(1);
      const existingPlans = await tx
        .select()
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.entityType, "product"),
            eq(schema.storefrontPlans.entityId, product.publicId),
            eq(schema.storefrontPlans.status, "active"),
          ),
        );
      if (
        product.leadMagnet &&
        (isPaidPlanKind(checked.value.kind) || existingPlans.length > 0)
      ) {
        return leadMagnetPlanError();
      }
      if (existingPlans.some((plan) => isDuplicatePlan(checked.value, plan, currency))) {
        return duplicatePlanError();
      }
      const row = {
        id: uuidv7(clock),
        publicId: createPublicId("pln", clock),
        schoolId: ctx.tenantId!,
        entityType: "product" as const,
        entityId: product.publicId,
        name: input.name.trim(),
        description: input.description ?? "",
        includedProducts: input.includedProducts ?? [],
        includesAllProducts: false,
        kind: checked.value.kind,
        oneTimeAmount: checked.value.oneTimeAmount,
        emiAmount: checked.value.emiAmount,
        emiTotalInstallments: checked.value.emiTotalInstallments,
        subscriptionMonthlyAmount: checked.value.subscriptionMonthlyAmount,
        subscriptionYearlyAmount: checked.value.subscriptionYearlyAmount,
        amountMinor: checked.value.amountMinor,
        billingInterval: checked.value.billingInterval,
        installmentCount: checked.value.installmentCount,
        providerProductId: input.providerProductId?.trim() || null,
        status: "active" as const,
        isDefault: defaults.length === 0,
        recommended: false,
        createdBy: ctx.principalId,
        trialDays: trial.value.trialDays,
        trialRequiresPaymentMethod: trial.value.trialRequiresPaymentMethod,
        createdAt: now,
        updatedAt: now,
      };
      await tx.insert(schema.storefrontPlans).values(row);
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: ctx.tenantId!,
        actorId: ctx.principalId,
        action: "storefront_plan.created",
        resourceType: "storefront_plan",
        resourceId: row.publicId,
        requestId: ctx.requestId,
        createdAt: now,
      });
      return {
        ok: true as const,
        value: planToDto(row, publicSchoolId, product.publicId, currency),
      };
    });
  } catch (error) {
    if (
      String(error).includes("storefront_plans_active_") &&
      String(error).includes("_uidx")
    ) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "duplicate_payment_plan" },
        }),
      };
    }
    throw error;
  }
}

export async function updatePlan(
  db: AppDb,
  ctx: StorefrontContext,
  publicSchoolId: string,
  planPublicId: string,
  input: {
    name?: string;
    description?: string;
    includedProducts?: string[];
    includesAllProducts?: boolean;
    type?: SourcePlanType;
    kind?: TargetPlanKind;
    oneTimeAmount?: number | null;
    emiAmount?: number | null;
    emiTotalInstallments?: number | null;
    subscriptionMonthlyAmount?: number | null;
    subscriptionYearlyAmount?: number | null;
    amountMinor?: number;
    billingInterval?: "month" | "year" | null;
    installmentCount?: number | null;
    providerProductId?: string | null;
    trialDays?: number | null;
    trialRequiresPaymentMethod?: boolean;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: StorefrontPlanDto } | { ok: false; error: PlatformError }
> {
  if (!canWrite(ctx)) return forbidden();
  // Read and checked before the transaction: turning on the school's first
  // trial re-registers its payment webhook, a provider call that must not
  // hold the transaction open (and must stick even if the save then fails).
  const rows = await db
    .select({
      plan: schema.storefrontPlans,
      product: schema.products,
      school: schema.schools,
    })
    .from(schema.storefrontPlans)
    .innerJoin(
      schema.products,
      and(
        eq(schema.products.publicId, schema.storefrontPlans.entityId),
        eq(schema.storefrontPlans.entityType, "product"),
      ),
    )
    .innerJoin(schema.schools, eq(schema.schools.id, schema.storefrontPlans.schoolId))
    .where(
      and(
        eq(schema.storefrontPlans.publicId, planPublicId),
        eq(schema.storefrontPlans.schoolId, ctx.tenantId!),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false as const, error: createPlatformError("not_found") };
  if (row.plan.status === "archived") {
    return {
      ok: false as const,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "plan_archived" },
      }),
    };
  }
  const nextType =
    input.type ??
    (input.kind ? sourceTypeForKind(input.kind) : sourceTypeForKind(row.plan.kind));
  const nextKind =
    input.kind ?? (input.type ? kindForSourceType(input.type) : row.plan.kind);
  const currency = normalizeSchoolCurrency(row.school.currency);
  const price = mergePlanPrice(input, row.plan, nextType, currency);
  if (!price.ok) return { ok: false as const, error: price.error };
  const candidate: PlanInput = {
    name: input.name?.trim() ?? row.plan.name,
    description: input.description ?? row.plan.description,
    includedProducts: input.includedProducts ?? row.plan.includedProducts,
    includesAllProducts: input.includesAllProducts ?? row.plan.includesAllProducts,
    type: nextType,
    kind: nextKind,
    ...price.value,
    providerProductId:
      input.providerProductId === undefined
        ? row.plan.providerProductId
        : input.providerProductId,
  };
  const checked = validatePlan(candidate, { currency });
  if (!checked.ok) return { ok: false as const, error: checked.error };
  const priceProblem = await planPriceProblem(db, ctx.tenantId!, checked.value, {
    currency,
    current: row.plan,
    paymentProviderOverride,
  });
  if (priceProblem) return { ok: false as const, error: priceProblem };
  if (
    row.product.leadMagnet &&
    isPaidPlanKind(checked.value.kind) &&
    !isPaidPlanKind(row.plan.kind)
  ) {
    return leadMagnetPlanError();
  }
  // Trials apply to new sign-ups only: a learner's trial length is fixed
  // on their checkout attempt when it starts.
  const trial = resolvePlanTrial(input, {
    kind: checked.value.kind,
    current: row.plan,
    capability: capabilityFromSettings(
      row.school.paymentSettingsEncrypted,
      paymentProviderOverride,
    ),
  });
  if (!trial.ok) return trial;
  const resynced = await resyncWebhookIfFirstTrial(
    db,
    {
      schoolId: ctx.tenantId!,
      actorId: ctx.principalId,
      requestId: ctx.requestId,
      planId: row.plan.id,
      trialDaysBefore: row.plan.trialDays,
      trialDaysAfter: trial.value.trialDays,
    },
    clock,
  );
  if (!resynced.ok) return resynced;
  return db.transaction(async (tx) => {
    const existingPlans = await tx
      .select()
      .from(schema.storefrontPlans)
      .where(
        and(
          eq(schema.storefrontPlans.entityType, "product"),
          eq(schema.storefrontPlans.entityId, row.product.publicId),
          eq(schema.storefrontPlans.status, "active"),
        ),
      );
    if (
      existingPlans.some((plan) =>
        isDuplicatePlan(checked.value, plan, currency, row.plan.id),
      )
    ) {
      return duplicatePlanError();
    }
    const now = clock.now();
    const next = {
      name: candidate.name,
      description: candidate.description ?? "",
      includedProducts: candidate.includedProducts ?? [],
      kind: checked.value.kind,
      oneTimeAmount: checked.value.oneTimeAmount,
      emiAmount: checked.value.emiAmount,
      emiTotalInstallments: checked.value.emiTotalInstallments,
      subscriptionMonthlyAmount: checked.value.subscriptionMonthlyAmount,
      subscriptionYearlyAmount: checked.value.subscriptionYearlyAmount,
      amountMinor: checked.value.amountMinor,
      billingInterval: checked.value.billingInterval,
      installmentCount: checked.value.installmentCount,
      providerProductId: candidate.providerProductId?.trim() || null,
      trialDays: trial.value.trialDays,
      trialRequiresPaymentMethod: trial.value.trialRequiresPaymentMethod,
      updatedAt: now,
    };
    try {
      await tx
        .update(schema.storefrontPlans)
        .set(next)
        .where(eq(schema.storefrontPlans.id, row.plan.id));
    } catch (error) {
      if (
        String(error).includes("storefront_plans_active_") &&
        String(error).includes("_uidx")
      ) {
        return {
          ok: false as const,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "duplicate_payment_plan" },
          }),
        };
      }
      throw error;
    }
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: ctx.tenantId!,
      actorId: ctx.principalId,
      action: "storefront_plan.updated",
      resourceType: "storefront_plan",
      resourceId: row.plan.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
    return {
      ok: true as const,
      value: planToDto(
        { ...row.plan, ...next },
        publicSchoolId,
        row.product.publicId,
        normalizeSchoolCurrency(row.school.currency),
      ),
    };
  });
}

export async function setDefaultPlan(
  db: AppDb,
  ctx: StorefrontContext,
  publicSchoolId: string,
  planPublicId: string,
  clock: Clock,
): Promise<
  { ok: true; value: StorefrontPlanDto } | { ok: false; error: PlatformError }
> {
  if (!canWrite(ctx)) return forbidden();
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        plan: schema.storefrontPlans,
        product: schema.products,
        school: schema.schools,
      })
      .from(schema.storefrontPlans)
      .innerJoin(
        schema.products,
        and(
          eq(schema.products.publicId, schema.storefrontPlans.entityId),
          eq(schema.storefrontPlans.entityType, "product"),
        ),
      )
      .innerJoin(schema.schools, eq(schema.schools.id, schema.storefrontPlans.schoolId))
      .where(
        and(
          eq(schema.storefrontPlans.publicId, planPublicId),
          eq(schema.storefrontPlans.schoolId, ctx.tenantId!),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return { ok: false as const, error: createPlatformError("not_found") };
    if (row.plan.status !== "active") {
      return {
        ok: false as const,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "plan_archived" },
        }),
      };
    }
    const now = clock.now();
    await tx
      .update(schema.storefrontPlans)
      .set({ isDefault: false, updatedAt: now })
      .where(
        and(
          eq(schema.storefrontPlans.entityType, "product"),
          eq(schema.storefrontPlans.entityId, row.product.publicId),
          eq(schema.storefrontPlans.status, "active"),
        ),
      );
    await tx
      .update(schema.storefrontPlans)
      .set({ isDefault: true, updatedAt: now })
      .where(eq(schema.storefrontPlans.id, row.plan.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: ctx.tenantId!,
      actorId: ctx.principalId,
      action: "storefront_plan.defaulted",
      resourceType: "storefront_plan",
      resourceId: row.plan.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
    return {
      ok: true as const,
      value: planToDto(
        { ...row.plan, isDefault: true, updatedAt: now },
        publicSchoolId,
        row.product.publicId,
        normalizeSchoolCurrency(row.school.currency),
      ),
    };
  });
}

export async function archivePlan(
  db: AppDb,
  ctx: StorefrontContext,
  publicSchoolId: string,
  planPublicId: string,
  clock: Clock,
): Promise<
  { ok: true; value: StorefrontPlanDto } | { ok: false; error: PlatformError }
> {
  if (!canWrite(ctx)) return forbidden();
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        plan: schema.storefrontPlans,
        product: schema.products,
        school: schema.schools,
      })
      .from(schema.storefrontPlans)
      .innerJoin(
        schema.products,
        and(
          eq(schema.products.publicId, schema.storefrontPlans.entityId),
          eq(schema.storefrontPlans.entityType, "product"),
        ),
      )
      .innerJoin(schema.schools, eq(schema.schools.id, schema.storefrontPlans.schoolId))
      .where(
        and(
          eq(schema.storefrontPlans.publicId, planPublicId),
          eq(schema.storefrontPlans.schoolId, ctx.tenantId!),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return { ok: false as const, error: createPlatformError("not_found") };
    if (row.plan.isDefault) {
      return {
        ok: false as const,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "default_plan_cannot_be_archived" },
        }),
      };
    }
    const now = clock.now();
    await tx
      .update(schema.storefrontPlans)
      .set({ status: "archived", isDefault: false, updatedAt: now })
      .where(eq(schema.storefrontPlans.id, row.plan.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: ctx.tenantId!,
      actorId: ctx.principalId,
      action: "storefront_plan.archived",
      resourceType: "storefront_plan",
      resourceId: row.plan.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
    const updated = {
      ...row.plan,
      status: "archived" as const,
      updatedAt: now,
    };
    return {
      ok: true as const,
      value: planToDto(
        updated,
        publicSchoolId,
        row.product.publicId,
        normalizeSchoolCurrency(row.school.currency),
      ),
    };
  });
}
