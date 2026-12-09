import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type { PlanOrderBump, SetPlanOrderBumpBody } from "@courselit/api-contract";
import { and, eq, inArray, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { StorefrontContext } from "./storefront.js";
import { amountMinorForPlan, normalizeSchoolCurrency } from "./storefront.js";
import type { AppDb } from "./types.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };
type PlanRow = typeof schema.storefrontPlans.$inferSelect;
type OfferRow = typeof schema.checkoutOffers.$inferSelect;
type ProductRow = typeof schema.products.$inferSelect;
type PlanEntity = "product" | "community";

export type OrderBumpUnavailableReason = NonNullable<
  PlanOrderBump["unavailableReason"]
>;

/** An offer with what checkout needs to sell it, and whether it can. */
export type ResolvedOrderBump = {
  offer: OfferRow;
  addOnProduct: ProductRow;
  /** The add-on product's active one-time plan. */
  addOnPlan: PlanRow | null;
  listAmountMinor: number | null;
  /** What the learner pays: the lower of the plan price and the special price. */
  amountMinor: number | null;
  unavailableReason: OrderBumpUnavailableReason | null;
};

function invalid(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

function forbidden(): { ok: false; error: PlatformError } {
  return { ok: false, error: createPlatformError("forbidden") };
}

function notFound(): { ok: false; error: PlatformError } {
  return { ok: false, error: createPlatformError("not_found") };
}

function writePermission(entity: PlanEntity) {
  return entity === "product" ? "products:write" : "communities:write";
}

/** Whether buying `plan` already gives the learner the product. */
function planIncludesProduct(plan: PlanRow, productPublicId: string): boolean {
  return plan.includesAllProducts || plan.includedProducts.includes(productPublicId);
}

/** A main plan can carry an offer only while it is an active one-time plan. */
function planEligible(plan: PlanRow): boolean {
  return plan.kind === "one_time" && plan.status === "active";
}

async function activeOneTimePlans(
  db: AppDb,
  schoolId: string,
  productPublicIds: string[],
): Promise<Map<string, PlanRow>> {
  if (productPublicIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "product"),
        inArray(schema.storefrontPlans.entityId, productPublicIds),
        eq(schema.storefrontPlans.kind, "one_time"),
        eq(schema.storefrontPlans.status, "active"),
      ),
    );
  return new Map(rows.map((row) => [row.entityId, row]));
}

/** Communities, by public ID, that ask staff to approve new members. */
async function communitiesNeedingApproval(
  db: AppDb,
  schoolId: string,
  communityPublicIds: string[],
): Promise<Set<string>> {
  if (communityPublicIds.length === 0) return new Set();
  const rows = await db
    .select({
      publicId: schema.communities.publicId,
      autoAcceptMembers: schema.communities.autoAcceptMembers,
    })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        inArray(schema.communities.publicId, communityPublicIds),
      ),
    );
  return new Set(
    rows.filter((row) => !row.autoAcceptMembers).map((row) => row.publicId),
  );
}

/**
 * The offers on the given plans, keyed by plan ID, each with its add-on and
 * whether it can be shown at checkout now.
 */
export async function resolveOrderBumps(
  db: AppDb,
  schoolId: string,
  plans: readonly PlanRow[],
  currency: string,
): Promise<Map<string, ResolvedOrderBump>> {
  if (plans.length === 0) return new Map();
  const rows = await db
    .select({ offer: schema.checkoutOffers, addOnProduct: schema.products })
    .from(schema.checkoutOffers)
    .innerJoin(
      schema.products,
      eq(schema.products.id, schema.checkoutOffers.addOnProductId),
    )
    .where(
      and(
        eq(schema.checkoutOffers.schoolId, schoolId),
        inArray(
          schema.checkoutOffers.sourcePlanId,
          plans.map((plan) => plan.id),
        ),
      ),
    );
  if (rows.length === 0) return new Map();
  const plansById = new Map(plans.map((plan) => [plan.id, plan]));
  const [addOnPlans, needApproval] = await Promise.all([
    activeOneTimePlans(
      db,
      schoolId,
      rows.map((row) => row.addOnProduct.publicId),
    ),
    communitiesNeedingApproval(
      db,
      schoolId,
      plans
        .filter((plan) => plan.entityType === "community")
        .map((plan) => plan.entityId),
    ),
  ]);
  const resolved = new Map<string, ResolvedOrderBump>();
  for (const { offer, addOnProduct } of rows) {
    const plan = plansById.get(offer.sourcePlanId)!;
    const addOnPlan =
      addOnProduct.status === "published"
        ? (addOnPlans.get(addOnProduct.publicId) ?? null)
        : null;
    const listAmountMinor = addOnPlan ? amountMinorForPlan(addOnPlan, currency) : null;
    const amountMinor =
      listAmountMinor === null
        ? null
        : Math.min(listAmountMinor, offer.specialAmountMinor ?? listAmountMinor);
    const unavailableReason: OrderBumpUnavailableReason | null = !planEligible(plan)
      ? "plan_not_eligible"
      : !addOnPlan || !amountMinor
        ? "add_on_unavailable"
        : plan.entityType === "community" && needApproval.has(plan.entityId)
          ? "community_requires_approval"
          : planIncludesProduct(plan, addOnProduct.publicId)
            ? "add_on_included"
            : null;
    resolved.set(plan.id, {
      offer,
      addOnProduct,
      addOnPlan,
      listAmountMinor,
      amountMinor,
      unavailableReason,
    });
  }
  return resolved;
}

export function orderBumpToDto(resolved: ResolvedOrderBump): PlanOrderBump {
  const { offer, addOnProduct, addOnPlan } = resolved;
  return {
    id: offer.publicId,
    addOnProductId: addOnProduct.publicId,
    addOnProductTitle: addOnProduct.title,
    addOnPlanId: addOnPlan?.publicId ?? null,
    listAmountMinor: resolved.listAmountMinor,
    specialAmountMinor: offer.specialAmountMinor,
    amountMinor: resolved.amountMinor,
    headline: offer.headline,
    description: offer.description,
    enabled: offer.enabled,
    available: resolved.unavailableReason === null,
    unavailableReason: resolved.unavailableReason,
    createdAt: serializeDate(offer.createdAt),
    updatedAt: serializeDate(offer.updatedAt),
  };
}

/** Adds each plan's offer to a staff plan list. */
export async function withOrderBumps<T extends { id: string }>(
  db: AppDb,
  schoolId: string,
  plans: readonly PlanRow[],
  dtos: T[],
  currency: string,
): Promise<Array<T & { orderBump: PlanOrderBump | null }>> {
  const resolved = await resolveOrderBumps(db, schoolId, plans, currency);
  const byPublicId = new Map(plans.map((plan) => [plan.publicId, plan.id]));
  return dtos.map((dto) => {
    const offer = resolved.get(byPublicId.get(dto.id) ?? "");
    return { ...dto, orderBump: offer ? orderBumpToDto(offer) : null };
  });
}

async function loadPlan(
  db: AppDb,
  schoolId: string,
  entity: PlanEntity,
  planPublicId: string,
) {
  const rows = await db
    .select({ plan: schema.storefrontPlans, school: schema.schools })
    .from(schema.storefrontPlans)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.storefrontPlans.schoolId))
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, entity),
        eq(schema.storefrontPlans.publicId, planPublicId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** Offers an add-on at checkout for a plan, replacing any offer it has. */
export async function setPlanOrderBump(
  db: AppDb,
  ctx: StorefrontContext,
  input: { entity: PlanEntity; planPublicId: string; body: SetPlanOrderBumpBody },
  clock: Clock,
): Promise<Result<PlanOrderBump>> {
  if (!ctx.tenantId || !ctx.permissions.has(writePermission(input.entity))) {
    return forbidden();
  }
  const schoolId = ctx.tenantId;
  const loaded = await loadPlan(db, schoolId, input.entity, input.planPublicId);
  if (!loaded) return notFound();
  const { plan } = loaded;
  const currency = normalizeSchoolCurrency(loaded.school.currency);
  if (!planEligible(plan)) return invalid("order_bump_plan_not_one_time");
  if (input.entity === "community") {
    const needApproval = await communitiesNeedingApproval(db, schoolId, [
      plan.entityId,
    ]);
    if (needApproval.has(plan.entityId)) {
      return invalid("order_bump_community_requires_approval");
    }
  }
  // Scoped to this school, so an offer never sells another school's product.
  const addOnRows = await db
    .select()
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, schoolId),
        or(
          eq(schema.products.publicId, input.body.addOnProductId),
          eq(schema.products.slug, input.body.addOnProductId),
        ),
      ),
    )
    .limit(1);
  const addOnProduct = addOnRows[0];
  if (!addOnProduct) return invalid("order_bump_add_on_not_found");
  if (input.entity === "product" && addOnProduct.publicId === plan.entityId) {
    return invalid("order_bump_same_product");
  }
  if (planIncludesProduct(plan, addOnProduct.publicId)) {
    return invalid("order_bump_add_on_included");
  }
  const addOnPlan =
    addOnProduct.status === "published"
      ? (await activeOneTimePlans(db, schoolId, [addOnProduct.publicId])).get(
          addOnProduct.publicId,
        )
      : undefined;
  if (!addOnPlan) return invalid("order_bump_add_on_unavailable");
  const listAmountMinor = amountMinorForPlan(addOnPlan, currency);
  if (
    input.body.specialAmountMinor !== null &&
    input.body.specialAmountMinor > listAmountMinor
  ) {
    return invalid("order_bump_special_price_too_high");
  }
  const now = clock.now();
  const offer = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(schema.checkoutOffers)
      .values({
        id: uuidv7(clock),
        publicId: createPublicId("cof", clock),
        schoolId,
        sourcePlanId: plan.id,
        addOnProductId: addOnProduct.id,
        specialAmountMinor: input.body.specialAmountMinor,
        headline: input.body.headline,
        description: input.body.description,
        enabled: input.body.enabled,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.checkoutOffers.sourcePlanId,
        set: {
          addOnProductId: addOnProduct.id,
          specialAmountMinor: input.body.specialAmountMinor,
          headline: input.body.headline,
          description: input.body.description,
          enabled: input.body.enabled,
          updatedAt: now,
        },
      })
      .returning();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: ctx.principalId,
      action: "checkout_offer.set",
      resourceType: "checkout_offer",
      resourceId: saved!.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
    return saved!;
  });
  const resolved = await resolveOrderBumps(db, schoolId, [plan], currency);
  const result = resolved.get(plan.id);
  if (!result || result.offer.id !== offer.id) return notFound();
  return { ok: true, value: orderBumpToDto(result) };
}

/** Stops offering an add-on at checkout for a plan. */
export async function removePlanOrderBump(
  db: AppDb,
  ctx: StorefrontContext,
  input: { entity: PlanEntity; planPublicId: string },
  clock: Clock,
): Promise<Result<{ id: string }>> {
  if (!ctx.tenantId || !ctx.permissions.has(writePermission(input.entity))) {
    return forbidden();
  }
  const schoolId = ctx.tenantId;
  const loaded = await loadPlan(db, schoolId, input.entity, input.planPublicId);
  if (!loaded) return notFound();
  const now = clock.now();
  return db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(schema.checkoutOffers)
      .where(
        and(
          eq(schema.checkoutOffers.schoolId, schoolId),
          eq(schema.checkoutOffers.sourcePlanId, loaded.plan.id),
        ),
      )
      .returning();
    if (!removed) return notFound();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: ctx.principalId,
      action: "checkout_offer.removed",
      resourceType: "checkout_offer",
      resourceId: removed.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
    return { ok: true as const, value: { id: removed.publicId } };
  });
}
