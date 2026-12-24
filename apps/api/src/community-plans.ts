import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type { MediaRef } from "@courselit/api-contract";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { withOrderBumps } from "./checkout-offers.js";
import * as schema from "./db/schema/index.js";
import {
  planPriceProblem,
  purchasablePlans,
  schoolAcceptsPayments,
} from "./payment-readiness.js";
import type { PaymentProvider } from "./payments.js";
import { queuePlanIncludedProductsSync } from "./plan-included-products.js";
import {
  type PlanTrialFields,
  publicTrialFields,
  resolvePlanTrial,
  resyncWebhookIfFirstTrial,
  schoolTrialCapability,
  staffTrialFields,
  storedTrialFields,
} from "./plan-trials.js";
import { productFeaturedImageFor } from "./products.js";
import {
  amountMinorForPlan,
  kindForSourceType,
  type PlanInput,
  type StorefrontContext,
  sourceAmountsForRow,
  sourceTypeForKind,
  validatePlan,
} from "./storefront.js";
import type { AppDb } from "./types.js";

export type CommunityPlanDto = {
  id: string;
  schoolId: string;
  communityId: string;
  name: string;
  description: string;
  includesAllProducts: boolean;
  includedProducts: string[];
  providerProductId: string | null;
  type: "free" | "onetime" | "emi" | "subscription";
  kind: "free" | "one_time" | "subscription" | "installment";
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
  recommended: boolean;
  trialDays: number | null;
  trialRequiresPaymentMethod: boolean;
  trialIssue?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PublicIncludedProductDto = {
  id: string;
  kind: "course" | "download";
  slug: string;
  title: string;
  featuredImage: MediaRef | null;
};

export type PublicUnlockedSpaceDto = { id: string; name: string; slug: string };

export type PublicCommunityPlanDto = CommunityPlanDto & {
  includedProductSummaries: PublicIncludedProductDto[];
  unlockedSpaces: PublicUnlockedSpaceDto[];
};

/** A plan as created or edited: the shared plan fields plus the badge. */
export type CommunityPlanInput = PlanInput & { recommended?: boolean };

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

function canRead(context: StorefrontContext) {
  return Boolean(context.tenantId && context.permissions.has("communities:read"));
}

function canWrite(context: StorefrontContext) {
  return Boolean(context.tenantId && context.permissions.has("communities:write"));
}

function invalidPlan(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", {
      safeDetails: { reason },
    }),
  };
}

function duplicatePlan(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "duplicate_payment_plan" },
    }),
  };
}

function normalizeCurrency(value: string | null | undefined) {
  const currency = value?.trim().toUpperCase();
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : "USD";
}

export function communityPlanToDto(
  row: typeof schema.storefrontPlans.$inferSelect,
  schoolPublicId: string,
  communityPublicId: string,
  currency: string,
  trial: PlanTrialFields = storedTrialFields(row),
): CommunityPlanDto {
  const sourceAmounts = sourceAmountsForRow(row, currency);
  return {
    id: row.publicId,
    schoolId: schoolPublicId,
    communityId: communityPublicId,
    name: row.name,
    description: row.description,
    includesAllProducts: row.includesAllProducts,
    includedProducts: row.includedProducts,
    providerProductId: row.providerProductId,
    type: sourceTypeForKind(row.kind),
    kind: row.kind,
    currency,
    ...sourceAmounts,
    // What checkout charges, in the school currency's minor unit.
    amountMinor: amountMinorForPlan(row, currency),
    billingInterval: row.billingInterval,
    installmentCount: row.installmentCount,
    status: row.status,
    isDefault: row.isDefault,
    recommended: row.recommended,
    ...trial,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

async function loadCommunity(db: AppDb, schoolId: string, publicId: string) {
  const rows = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        or(
          eq(schema.communities.publicId, publicId),
          eq(schema.communities.slug, publicId),
        ),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function loadSchool(db: AppDb, schoolId: string) {
  const rows = await db
    .select({ publicId: schema.schools.publicId, currency: schema.schools.currency })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * What a plan stores for its included products. An all-products plan keeps no
 * list: it covers every published product, so a list would only go stale.
 */
export function normalizeIncludedProducts(input: {
  includesAllProducts?: boolean;
  includedProducts?: string[];
}): { includesAllProducts: boolean; includedProducts: string[] } {
  if (input.includesAllProducts) return { includesAllProducts: true, includedProducts: [] };
  return {
    includesAllProducts: false,
    includedProducts: [...new Set(input.includedProducts ?? [])],
  };
}

/** Whether an edit changes which products the plan includes. */
export function includedProductsChanged(
  before: { includesAllProducts: boolean; includedProducts: string[] },
  after: { includesAllProducts: boolean; includedProducts: string[] },
): boolean {
  if (before.includesAllProducts !== after.includesAllProducts) return true;
  if (after.includesAllProducts) return false;
  const a = new Set(before.includedProducts);
  const b = new Set(after.includedProducts);
  return a.size !== b.size || [...a].some((id) => !b.has(id));
}

async function validateIncludedProducts(
  db: AppDb,
  schoolId: string,
  includedProducts: string[] | undefined,
) {
  const ids = includedProducts ?? [];
  if (ids.length === 0) return true;
  const rows = await db
    .select({ publicId: schema.products.publicId })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, schoolId),
        inArray(schema.products.publicId, ids),
      ),
    );
  return new Set(rows.map((row) => row.publicId)).size === new Set(ids).size;
}

export async function listCommunityPlans(
  db: AppDb,
  context: StorefrontContext,
  schoolPublicId: string,
  communityPublicId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<CommunityPlanDto[]>> {
  if (!canRead(context)) return { ok: false, error: createPlatformError("forbidden") };
  const community = await loadCommunity(db, context.tenantId!, communityPublicId);
  const school = await loadSchool(db, context.tenantId!);
  if (!community || !school)
    return { ok: false, error: createPlatformError("not_found") };
  const rows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, context.tenantId!),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, community.publicId),
      ),
    )
    .orderBy(asc(schema.storefrontPlans.createdAt));
  const currency = normalizeCurrency(school.currency);
  const capability = await schoolTrialCapability(
    db,
    context.tenantId!,
    paymentProviderOverride,
  );
  const requiresApproval = !community.autoAcceptMembers;
  return {
    ok: true,
    value: await withOrderBumps(
      db,
      context.tenantId!,
      rows,
      rows.map((row) =>
        communityPlanToDto(
          row,
          schoolPublicId,
          community.publicId,
          currency,
          staffTrialFields(row, capability, { requiresApproval }),
        ),
      ),
      currency,
    ),
  };
}

export async function listPublicCommunityPlans(
  db: AppDb,
  school: { schoolId: string; publicId: string },
  communityPublicId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<PublicCommunityPlanDto[]>> {
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  const schoolRow = await loadSchool(db, school.schoolId);
  if (!community || community.deletedAt || !schoolRow) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const allRows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, school.schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, community.publicId),
        eq(schema.storefrontPlans.status, "active"),
      ),
    )
    .orderBy(asc(schema.storefrontPlans.createdAt));
  // Paid plans can't be bought while the school has no payment provider, so
  // the join page never offers them.
  const rows = purchasablePlans(
    allRows,
    await schoolAcceptsPayments(db, school.schoolId, paymentProviderOverride),
  );
  // Visitors see the trial checkout offers now: none while the community
  // requires approval or the provider can't honour it.
  const capability = await schoolTrialCapability(
    db,
    school.schoolId,
    paymentProviderOverride,
  );
  const requiresApproval = !community.autoAcceptMembers;
  // An all-products plan lists no products: it has `includesAllProducts`.
  const [summaries, spacesFor] = await Promise.all([
    publishedIncludedProducts(
      db,
      school.schoolId,
      rows.flatMap((row) => (row.includesAllProducts ? [] : row.includedProducts)),
    ),
    communitySpacesByPlan(db, school.schoolId, community.publicId),
  ]);
  return {
    ok: true,
    value: rows.map((row) => {
      const listed = row.includesAllProducts ? [] : row.includedProducts;
      const includedProductSummaries = [...new Set(listed)]
        .map((id) => summaries.get(id))
        .filter((product): product is PublicIncludedProductDto => Boolean(product));
      return {
        ...communityPlanToDto(
          row,
          school.publicId,
          community.publicId,
          normalizeCurrency(schoolRow.currency),
          publicTrialFields(row, capability, { requiresApproval }),
        ),
        // Public visitors only see the published products a plan grants.
        includedProducts: includedProductSummaries.map((product) => product.id),
        includedProductSummaries,
        unlockedSpaces: spacesFor(row.id),
      };
    }),
  };
}

/**
 * The community spaces each plan of a community opens, in the order the
 * community lists them: spaces unlocked for the community with no plan picked
 * (every member gets them) and spaces unlocked for that plan. Course
 * discussion spaces are left out; they belong to their course.
 */
export async function communitySpacesByPlan(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
): Promise<(planRowId: string) => PublicUnlockedSpaceDto[]> {
  const unlocks = await db
    .select({
      unlockId: schema.spaceUnlocks.id,
      spaceId: schema.spaces.id,
      publicId: schema.spaces.publicId,
      name: schema.spaces.name,
      slug: schema.spaces.slug,
      position: schema.spaces.position,
    })
    .from(schema.spaceUnlocks)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.spaceUnlocks.spaceId))
    .where(
      and(
        eq(schema.spaceUnlocks.schoolId, schoolId),
        eq(schema.spaceUnlocks.entityType, "community"),
        eq(schema.spaceUnlocks.entityId, communityPublicId),
      ),
    )
    .orderBy(asc(schema.spaces.position), asc(schema.spaces.id));
  if (unlocks.length === 0) return () => [];
  const [planRows, courseSpaces] = await Promise.all([
    db
      .select({
        unlockId: schema.spaceUnlockPlans.unlockId,
        planId: schema.spaceUnlockPlans.paymentPlanId,
      })
      .from(schema.spaceUnlockPlans)
      .where(
        inArray(
          schema.spaceUnlockPlans.unlockId,
          unlocks.map((unlock) => unlock.unlockId),
        ),
      ),
    db
      .select({ spaceId: schema.products.discussionSpaceId })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.schoolId, schoolId),
          inArray(
            schema.products.discussionSpaceId,
            unlocks.map((unlock) => unlock.spaceId),
          ),
        ),
      ),
  ]);
  const courseSpaceIds = new Set(courseSpaces.map((row) => row.spaceId));
  const plansByUnlock = new Map<string, Set<string>>();
  for (const row of planRows) {
    const plans = plansByUnlock.get(row.unlockId) ?? new Set<string>();
    plans.add(row.planId);
    plansByUnlock.set(row.unlockId, plans);
  }
  const communitySpaces = unlocks.filter((unlock) => !courseSpaceIds.has(unlock.spaceId));
  return (planRowId) => {
    const seen = new Set<string>();
    const spaces: PublicUnlockedSpaceDto[] = [];
    for (const unlock of communitySpaces) {
      const plans = plansByUnlock.get(unlock.unlockId);
      if (plans && plans.size > 0 && !plans.has(planRowId)) continue;
      if (seen.has(unlock.spaceId)) continue;
      seen.add(unlock.spaceId);
      spaces.push({ id: unlock.publicId, name: unlock.name, slug: unlock.slug });
    }
    return spaces;
  };
}

/**
 * Make `planRowId` the community's only recommended plan, or take the badge
 * off it.
 */
async function setRecommended(
  db: AppDb,
  communityPublicId: string,
  planRowId: string,
  recommended: boolean,
) {
  if (recommended) {
    await db
      .update(schema.storefrontPlans)
      .set({ recommended: false })
      .where(
        and(
          eq(schema.storefrontPlans.entityType, "community"),
          eq(schema.storefrontPlans.entityId, communityPublicId),
          eq(schema.storefrontPlans.recommended, true),
        ),
      );
  }
  await db
    .update(schema.storefrontPlans)
    .set({ recommended })
    .where(eq(schema.storefrontPlans.id, planRowId));
}

async function publishedIncludedProducts(
  db: AppDb,
  schoolId: string,
  publicIds: string[],
): Promise<Map<string, PublicIncludedProductDto>> {
  const ids = [...new Set(publicIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, schoolId),
        inArray(schema.products.publicId, ids),
        eq(schema.products.status, "published"),
      ),
    );
  const summaries = await Promise.all(
    rows.map(async (row) => ({
      id: row.publicId,
      kind: row.kind,
      slug: row.slug,
      title: row.title,
      featuredImage: await productFeaturedImageFor(db, row),
    })),
  );
  return new Map(summaries.map((product) => [product.id, product]));
}

export async function createCommunityPlan(
  db: AppDb,
  context: StorefrontContext,
  schoolPublicId: string,
  communityPublicId: string,
  input: CommunityPlanInput,
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<CommunityPlanDto>> {
  if (!canWrite(context)) return { ok: false, error: createPlatformError("forbidden") };
  const community = await loadCommunity(db, context.tenantId!, communityPublicId);
  const school = await loadSchool(db, context.tenantId!);
  if (!community || !school)
    return { ok: false, error: createPlatformError("not_found") };
  const checked = validatePlan(input, {
    currency: normalizeCurrency(school.currency),
    allowIncludedProducts: true,
  });
  if (!checked.ok) return checked;
  const priceProblem = await planPriceProblem(db, context.tenantId!, checked.value, {
    currency: normalizeCurrency(school.currency),
    paymentProviderOverride,
  });
  if (priceProblem) return { ok: false, error: priceProblem };
  const included = normalizeIncludedProducts(input);
  if (
    !(await validateIncludedProducts(db, context.tenantId!, included.includedProducts))
  ) {
    return invalidPlan("invalid_included_products");
  }
  const trial = resolvePlanTrial(input, {
    kind: checked.value.kind,
    current: null,
    capability: await schoolTrialCapability(
      db,
      context.tenantId!,
      paymentProviderOverride,
    ),
    requiresApproval: !community.autoAcceptMembers,
  });
  if (!trial.ok) return trial;
  const resynced = await resyncWebhookIfFirstTrial(
    db,
    {
      schoolId: context.tenantId!,
      actorId: context.principalId,
      requestId: context.requestId,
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
      const existing = await tx
        .select()
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.entityType, "community"),
            eq(schema.storefrontPlans.entityId, community.publicId),
            eq(schema.storefrontPlans.status, "active"),
          ),
        );
      const row = {
        id: uuidv7(clock),
        publicId: createPublicId("pln", clock),
        schoolId: context.tenantId!,
        entityType: "community" as const,
        entityId: community.publicId,
        name: input.name.trim(),
        description: input.description ?? "",
        ...included,
        providerProductId: input.providerProductId?.trim() || null,
        kind: checked.value.kind,
        oneTimeAmount: checked.value.oneTimeAmount,
        emiAmount: checked.value.emiAmount,
        emiTotalInstallments: checked.value.emiTotalInstallments,
        subscriptionMonthlyAmount: checked.value.subscriptionMonthlyAmount,
        subscriptionYearlyAmount: checked.value.subscriptionYearlyAmount,
        amountMinor: checked.value.amountMinor,
        billingInterval: checked.value.billingInterval,
        installmentCount: checked.value.installmentCount,
        status: "active" as const,
        // Shown first when it's the only plan; never badged unless asked.
        isDefault: existing.every((plan) => !plan.isDefault),
        recommended: false,
        createdBy: context.principalId,
        trialDays: trial.value.trialDays,
        trialRequiresPaymentMethod: trial.value.trialRequiresPaymentMethod,
        createdAt: now,
        updatedAt: now,
      };
      await tx.insert(schema.storefrontPlans).values(row);
      if (input.recommended) {
        await setRecommended(tx as unknown as AppDb, community.publicId, row.id, true);
        row.recommended = true;
      }
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: context.tenantId!,
        actorId: context.principalId,
        action: "community_payment_plan.created",
        resourceType: "community_payment_plan",
        resourceId: row.publicId,
        requestId: context.requestId,
        createdAt: now,
      });
      return {
        ok: true as const,
        value: communityPlanToDto(
          row,
          schoolPublicId,
          community.publicId,
          normalizeCurrency(school.currency),
        ),
      };
    });
  } catch (error) {
    const errorText = `${error} ${(error as any)?.cause?.message ?? ""} ${(error as any)?.cause?.constraint ?? ""} ${(error as any)?.constraint ?? ""}`;
    if (errorText.includes("storefront_plans_")) return duplicatePlan();
    throw error;
  }
}

export async function updateCommunityPlan(
  db: AppDb,
  context: StorefrontContext,
  schoolPublicId: string,
  planPublicId: string,
  input: Partial<CommunityPlanInput>,
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<CommunityPlanDto>> {
  if (!canWrite(context)) return { ok: false, error: createPlatformError("forbidden") };
  const rows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, context.tenantId!),
        eq(schema.storefrontPlans.publicId, planPublicId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .limit(1);
  const existing = rows[0];
  if (!existing) return { ok: false, error: createPlatformError("not_found") };
  if (existing.status === "archived") {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "plan_archived" },
      }),
    };
  }
  const community = await loadCommunity(
    db,
    context.tenantId!,
    existing.entityId,
  );
  const school = await loadSchool(db, context.tenantId!);
  if (!community || !school)
    return { ok: false, error: createPlatformError("not_found") };
  const currency = normalizeCurrency(school.currency);
  const current = sourceAmountsForRow(existing, currency);
  const nextType =
    input.type ??
    (input.kind ? sourceTypeForKind(input.kind) : sourceTypeForKind(existing.kind));
  const preserve = nextType === sourceTypeForKind(existing.kind);
  const nextProviderProductId =
    input.providerProductId === undefined
      ? existing.providerProductId
      : input.providerProductId;
  const checked = validatePlan(
    {
      name: input.name?.trim() ?? existing.name,
      description: input.description ?? existing.description,
      includedProducts: input.includedProducts ?? existing.includedProducts,
      includesAllProducts: input.includesAllProducts ?? existing.includesAllProducts,
      providerProductId: nextProviderProductId,
      type: nextType,
      kind: input.kind ?? (input.type ? kindForSourceType(input.type) : existing.kind),
      oneTimeAmount:
        input.oneTimeAmount ?? (preserve ? current.oneTimeAmount : undefined),
      emiAmount: input.emiAmount ?? (preserve ? current.emiAmount : undefined),
      emiTotalInstallments:
        input.emiTotalInstallments ??
        (preserve ? current.emiTotalInstallments : undefined),
      subscriptionMonthlyAmount:
        input.subscriptionMonthlyAmount ??
        (preserve ? current.subscriptionMonthlyAmount : undefined),
      subscriptionYearlyAmount:
        input.subscriptionYearlyAmount ??
        (preserve ? current.subscriptionYearlyAmount : undefined),
      amountMinor: input.amountMinor,
      billingInterval:
        input.billingInterval !== undefined
          ? input.billingInterval
          : preserve
            ? existing.billingInterval
            : null,
      installmentCount:
        input.installmentCount !== undefined
          ? input.installmentCount
          : preserve
            ? existing.installmentCount
            : null,
    },
    { currency, allowIncludedProducts: true },
  );
  if (!checked.ok) return checked;
  const priceProblem = await planPriceProblem(db, context.tenantId!, checked.value, {
    currency,
    current: existing,
    paymentProviderOverride,
  });
  if (priceProblem) return { ok: false, error: priceProblem };
  const included = normalizeIncludedProducts({
    includesAllProducts: input.includesAllProducts ?? existing.includesAllProducts,
    // Switching back to a list starts from the list sent, or an empty one.
    includedProducts:
      input.includedProducts ??
      (input.includesAllProducts === false && existing.includesAllProducts
        ? []
        : existing.includedProducts),
  });
  if (
    !(await validateIncludedProducts(db, context.tenantId!, included.includedProducts))
  ) {
    return invalidPlan("invalid_included_products");
  }
  // Trials apply to new sign-ups only: a learner's trial length is fixed on
  // their checkout attempt when it starts.
  const trial = resolvePlanTrial(input, {
    kind: checked.value.kind,
    current: existing,
    capability: await schoolTrialCapability(
      db,
      context.tenantId!,
      paymentProviderOverride,
    ),
    requiresApproval: !community.autoAcceptMembers,
  });
  if (!trial.ok) return trial;
  const resynced = await resyncWebhookIfFirstTrial(
    db,
    {
      schoolId: context.tenantId!,
      actorId: context.principalId,
      requestId: context.requestId,
      planId: existing.id,
      trialDaysBefore: existing.trialDays,
      trialDaysAfter: trial.value.trialDays,
    },
    clock,
  );
  if (!resynced.ok) return resynced;
  const now = clock.now();
  const next = {
    name: input.name?.trim() ?? existing.name,
    description: input.description ?? existing.description,
    ...included,
    providerProductId: nextProviderProductId?.trim() || null,
    kind: checked.value.kind,
    oneTimeAmount: checked.value.oneTimeAmount,
    emiAmount: checked.value.emiAmount,
    emiTotalInstallments: checked.value.emiTotalInstallments,
    subscriptionMonthlyAmount: checked.value.subscriptionMonthlyAmount,
    subscriptionYearlyAmount: checked.value.subscriptionYearlyAmount,
    amountMinor: checked.value.amountMinor,
    billingInterval: checked.value.billingInterval,
    installmentCount: checked.value.installmentCount,
    trialDays: trial.value.trialDays,
    trialRequiresPaymentMethod: trial.value.trialRequiresPaymentMethod,
    updatedAt: now,
  };
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(schema.storefrontPlans)
        .set(next)
        .where(eq(schema.storefrontPlans.id, existing.id));
      if (input.recommended !== undefined && input.recommended !== existing.recommended) {
        await setRecommended(
          tx as unknown as AppDb,
          existing.entityId,
          existing.id,
          input.recommended,
        );
      }
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: context.tenantId!,
        actorId: context.principalId,
        action: "community_payment_plan.updated",
        resourceType: "community_payment_plan",
        resourceId: existing.publicId,
        requestId: context.requestId,
        createdAt: now,
      });
      // Members already on the plan get (or lose) the products in the
      // background, so the edit never waits on the whole membership.
      if (includedProductsChanged(existing, included)) {
        await queuePlanIncludedProductsSync(
          tx as unknown as AppDb,
          context.tenantId!,
          { planId: existing.publicId },
          clock,
        );
      }
    });
  } catch (error) {
    const errorText = `${error} ${(error as any)?.cause?.message ?? ""} ${(error as any)?.cause?.constraint ?? ""} ${(error as any)?.constraint ?? ""}`;
    if (errorText.includes("storefront_plans_")) return duplicatePlan();
    throw error;
  }
  return {
    ok: true,
    value: communityPlanToDto(
      { ...existing, ...next, recommended: input.recommended ?? existing.recommended },
      schoolPublicId,
      community.publicId,
      normalizeCurrency(school.currency),
    ),
  };
}

export async function setDefaultCommunityPlan(
  db: AppDb,
  context: StorefrontContext,
  schoolPublicId: string,
  planPublicId: string,
  clock: Clock,
): Promise<Result<CommunityPlanDto>> {
  if (!canWrite(context)) return { ok: false, error: createPlatformError("forbidden") };
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(schema.storefrontPlans)
      .where(
        and(
          eq(schema.storefrontPlans.schoolId, context.tenantId!),
          eq(schema.storefrontPlans.publicId, planPublicId),
          eq(schema.storefrontPlans.entityType, "community"),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return { ok: false as const, error: createPlatformError("not_found") };
    if (row.status === "archived")
      return { ok: false as const, error: createPlatformError("conflict") };
    const now = clock.now();
    await tx
      .update(schema.storefrontPlans)
      .set({ isDefault: false, updatedAt: now })
      .where(
        and(
          eq(schema.storefrontPlans.entityType, "community"),
          eq(schema.storefrontPlans.entityId, row.entityId),
          eq(schema.storefrontPlans.status, "active"),
        ),
      );
    await tx
      .update(schema.storefrontPlans)
      .set({ isDefault: true, updatedAt: now })
      .where(eq(schema.storefrontPlans.id, row.id));
    const school = await loadSchool(tx, context.tenantId!);
    if (!school) return { ok: false as const, error: createPlatformError("not_found") };
    const community = await loadCommunity(tx, context.tenantId!, row.entityId);
    if (!community)
      return { ok: false as const, error: createPlatformError("not_found") };
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: context.tenantId!,
      actorId: context.principalId,
      action: "community_payment_plan.defaulted",
      resourceType: "community_payment_plan",
      resourceId: row.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return {
      ok: true as const,
      value: communityPlanToDto(
        { ...row, isDefault: true, updatedAt: now },
        schoolPublicId,
        community.publicId,
        normalizeCurrency(school.currency),
      ),
    };
  });
}

export async function archiveCommunityPlan(
  db: AppDb,
  context: StorefrontContext,
  schoolPublicId: string,
  planPublicId: string,
  clock: Clock,
): Promise<Result<CommunityPlanDto>> {
  if (!canWrite(context)) return { ok: false, error: createPlatformError("forbidden") };
  const rows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, context.tenantId!),
        eq(schema.storefrontPlans.publicId, planPublicId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  if (row.status === "archived") {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "plan_archived" },
      }),
    };
  }
  if (row.isDefault) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "default_plan_cannot_be_archived" },
      }),
    };
  }
  const now = clock.now();
  const community = await loadCommunity(db, context.tenantId!, row.entityId);
  const school = await loadSchool(db, context.tenantId!);
  if (!school || !community)
    return { ok: false, error: createPlatformError("not_found") };
  await db.transaction(async (tx) => {
    await tx
      .update(schema.storefrontPlans)
      .set({ status: "archived", isDefault: false, recommended: false, updatedAt: now })
      .where(eq(schema.storefrontPlans.id, row.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: context.tenantId!,
      actorId: context.principalId,
      action: "community_payment_plan.archived",
      resourceType: "community_payment_plan",
      resourceId: row.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
  });
  return {
    ok: true,
      value: communityPlanToDto(
      { ...row, status: "archived", isDefault: false, recommended: false, updatedAt: now },
      schoolPublicId,
      community.publicId,
      normalizeCurrency(school.currency),
    ),
  };
}
