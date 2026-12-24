/**
 * v0 invoices → payment history. v0 records one `invoices` document per
 * payment attempt, tied to a membership by its `membershipId`. 1.0 keeps a
 * sale as a checkout attempt, its payment and its invoice, for a product or
 * a community, so each paid v0 invoice becomes those three rows on the
 * membership the earlier steps imported.
 *
 * - Only paid invoices move. v0 also kept an invoice for each checkout that
 *   was started and never paid (`pending`) or that failed; they're counted,
 *   not imported, since no money changed hands.
 * - The rows are history: nothing is charged, granted or emailed. Revenue
 *   and the learner's purchases show them.
 * - The payment keeps the provider's transaction ID, so a refund the
 *   provider reports later finds it. Without one it gets a `v0-invoice:` ID.
 * - Gateway subscriptions aren't recreated (see enrolments.ts): a payment on
 *   a subscription plan is recorded as one payment of it.
 */
import { majorToMinor } from "@courselit/api-contract/money";
import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";
const INVOICES = "invoices";
const PROVIDERS = ["stripe", "razorpay"] as const;
type Provider = (typeof PROVIDERS)[number];

type JsonRecord = Record<string, unknown>;

export type InvoiceImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  rejected: number;
  /** Pending or failed v0 invoices: checkouts that never took money. */
  notPaid: number;
  productInvoices: number;
  communityInvoices: number;
};

export type InvoiceImportRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_id"
    | "duplicate_source_id"
    | "invalid_amount"
    | "provider_unsupported"
    | "membership_mapping_missing"
    | "plan_missing"
    | "duplicate_payment";
  details?: Record<string, string | number | boolean | null>;
};

export type InvoiceImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: InvoiceImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: InvoiceImportRejection[];
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function idValue(value: unknown): string | null {
  const object = asRecord(value);
  if (object && typeof object.$oid === "string") return object.$oid.trim() || null;
  return stringValue(value);
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const object = asRecord(value);
  if (object?.$date !== undefined) return dateValue(object.$date);
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const object = asRecord(value);
  for (const key of ["$numberDouble", "$numberInt", "$numberLong", "$numberDecimal"]) {
    if (typeof object?.[key] === "string") {
      const parsed = Number(object[key]);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

function persistableCounts(
  counts: InvoiceImportCounts,
  rejectionByCode: Record<string, number>,
): Record<string, number> {
  return {
    ...counts,
    ...Object.fromEntries(
      Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count]),
    ),
  };
}

export async function importLegacyInvoices(
  db: AppDb,
  input: {
    invoices: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
    /** Refer only to records imported into this school (see scope.ts). */
    schoolId?: string;
  },
): Promise<InvoiceImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const counts: InvoiceImportCounts = {
    seen: input.invoices.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    notPaid: 0,
    productInvoices: 0,
    communityInvoices: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: InvoiceImportRejection[] = [];

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "invoices",
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const reject = (
    sourceId: string | null,
    code: InvoiceImportRejection["code"],
    details?: InvoiceImportRejection["details"],
  ) => {
    rejections.push({ sourceCollection: INVOICES, sourceId, code, ...(details ? { details } : {}) });
    counts.rejected += 1;
    rejectionByCode[code] = (rejectionByCode[code] ?? 0) + 1;
  };
  const mapping = async (collection: string, sourceId: string, targetTable: string, schoolId?: string) => {
    const [row] = await db
      .select({ targetId: schema.migrationMappings.targetId })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, collection),
          eq(schema.migrationMappings.sourceId, sourceId),
          eq(schema.migrationMappings.targetTable, targetTable),
          mappedInSchool(schoolId),
        ),
      )
      .limit(1);
    return row?.targetId ?? null;
  };
  const addMapping = (sourceId: string, targetTable: string, targetId: string, schoolId: string) =>
    db.insert(schema.migrationMappings).values({
      id: uuidv7(input.clock),
      sourceSystem,
      sourceCollection: INVOICES,
      sourceId,
      targetTable,
      targetId,
      schoolId,
      runId,
      createdAt: now,
    });
  const paymentExists = async (providerPaymentId: string) => {
    const [product] = await db
      .select({ id: schema.storefrontPayments.id })
      .from(schema.storefrontPayments)
      .where(eq(schema.storefrontPayments.providerPaymentId, providerPaymentId))
      .limit(1);
    if (product) return true;
    const [community] = await db
      .select({ id: schema.communityPayments.id })
      .from(schema.communityPayments)
      .where(eq(schema.communityPayments.providerPaymentId, providerPaymentId))
      .limit(1);
    return Boolean(community);
  };

  try {
    const seenIds = new Set<string>();
    const paymentIds = new Set<string>();
    for (const raw of input.invoices) {
      const record = asRecord(raw);
      const sourceId = stringValue(record?.invoiceId) ?? idValue(record?._id);
      if (!record || !sourceId) {
        reject(sourceId, record ? "invalid_id" : "invalid_record");
        continue;
      }
      if (seenIds.has(sourceId)) {
        reject(sourceId, "duplicate_source_id");
        continue;
      }
      seenIds.add(sourceId);
      if (
        (await mapping(INVOICES, sourceId, "storefrontInvoices")) ||
        (await mapping(INVOICES, sourceId, "communityInvoices"))
      ) {
        counts.alreadyMapped += 1;
        continue;
      }
      if (stringValue(record.status) !== "paid") {
        counts.notPaid += 1;
        continue;
      }

      const provider = stringValue(record.paymentProcessor)?.toLowerCase() ?? null;
      if (!provider || !PROVIDERS.includes(provider as Provider)) {
        reject(sourceId, "provider_unsupported", { provider });
        continue;
      }
      const currency = stringValue(record.currencyISOCode)?.toUpperCase() ?? null;
      const amount = numberValue(record.amount);
      const amountMinor = currency && amount !== null ? majorToMinor(amount, currency) : null;
      if (!currency || amountMinor === null) {
        reject(sourceId, "invalid_amount");
        continue;
      }

      const v0MembershipId = stringValue(record.membershipId);
      // The enrolments step maps course memberships under v0's collection
      // name; the communities step uses its own.
      const membershipTarget = v0MembershipId
        ? ((await mapping("memberships", v0MembershipId, "learnerMemberships", input.schoolId)) ??
          (await mapping("communityMemberships", v0MembershipId, "learnerMemberships", input.schoolId)))
        : null;
      const [membership] = membershipTarget
        ? await db
            .select()
            .from(schema.learnerMemberships)
            .where(eq(schema.learnerMemberships.id, membershipTarget))
            .limit(1)
        : [];
      if (!membership) {
        reject(sourceId, "membership_mapping_missing");
        continue;
      }
      const [plan] = membership.paymentPlanId
        ? await db
            .select({ id: schema.storefrontPlans.id, kind: schema.storefrontPlans.kind })
            .from(schema.storefrontPlans)
            .where(
              and(
                eq(schema.storefrontPlans.schoolId, membership.schoolId),
                eq(schema.storefrontPlans.publicId, membership.paymentPlanId),
              ),
            )
            .limit(1)
        : [];
      if (!plan) {
        reject(sourceId, "plan_missing");
        continue;
      }
      const providerPaymentId =
        stringValue(record.paymentProcessorTransactionId) ?? `v0-invoice:${sourceId}`;
      if (paymentIds.has(providerPaymentId) || (await paymentExists(providerPaymentId))) {
        reject(sourceId, "duplicate_payment");
        continue;
      }
      // The community or product the membership is in.
      const entityTable = membership.entityType === "community" ? schema.communities : schema.products;
      const [entity] = await db
        .select({ id: entityTable.id })
        .from(entityTable)
        .where(and(eq(entityTable.schoolId, membership.schoolId), eq(entityTable.publicId, membership.entityId)))
        .limit(1);
      if (!entity) {
        reject(sourceId, "membership_mapping_missing");
        continue;
      }
      paymentIds.add(providerPaymentId);

      counts.ready += 1;
      if (mode !== "apply") continue;

      const createdAt = dateValue(record.createdAt) ?? now;
      const paidAt = dateValue(record.updatedAt) ?? createdAt;
      const kind =
        plan.kind === "subscription" ? "subscription" : plan.kind === "installment" ? "installment" : "one_time";
      const checkout = {
        id: uuidv7(input.clock),
        publicId: createPublicId("chk", input.clock),
        schoolId: membership.schoolId,
        schoolAccountId: membership.schoolAccountId,
        planId: plan.id,
        membershipId: membership.id,
        provider: provider as Provider,
        idempotencyKey: `v0-invoice:${sourceId}`,
        status: "paid" as const,
        currency,
        amountMinor,
        createdAt,
        updatedAt: paidAt,
        completedAt: paidAt,
      };
      const payment = {
        id: uuidv7(input.clock),
        publicId: createPublicId("pay", input.clock),
        checkoutId: checkout.id,
        membershipId: membership.id,
        providerPaymentId,
        kind,
        status: "succeeded" as const,
        currency,
        amountMinor,
        occurredAt: paidAt,
        createdAt,
        updatedAt: paidAt,
      } as const;
      const invoice = {
        id: uuidv7(input.clock),
        publicId: createPublicId("inv", input.clock),
        paymentId: payment.id,
        checkoutId: checkout.id,
        membershipId: membership.id,
        providerInvoiceId: null,
        status: "paid" as const,
        currency,
        amountMinor,
        issuedAt: createdAt,
        updatedAt: paidAt,
      };

      // The checkout's one line, which revenue and analytics add up.
      const item = {
        id: uuidv7(input.clock),
        publicId: createPublicId("cki", input.clock),
        schoolId: membership.schoolId,
        role: "main" as const,
        planId: plan.id,
        currency,
        listAmountMinor: amountMinor,
        amountMinor,
        discountAmountMinor: 0,
        createdAt,
      };

      if (membership.entityType === "community") {
        await db.insert(schema.communityCheckoutAttempts).values({ ...checkout, communityId: entity.id });
        await db
          .insert(schema.checkoutItems)
          .values({ ...item, communityCheckoutId: checkout.id, entityType: "community", communityId: entity.id });
        await db.insert(schema.communityPayments).values(payment);
        await db.insert(schema.communityInvoices).values(invoice);
        await addMapping(sourceId, "communityInvoices", invoice.id, membership.schoolId);
        counts.communityInvoices += 1;
      } else {
        await db.insert(schema.storefrontCheckoutAttempts).values({ ...checkout, productId: entity.id });
        await db
          .insert(schema.checkoutItems)
          .values({ ...item, storefrontCheckoutId: checkout.id, entityType: "product", productId: entity.id });
        await db.insert(schema.storefrontPayments).values(payment);
        await db.insert(schema.storefrontInvoices).values({ ...invoice, createdAt });
        await addMapping(sourceId, "storefrontInvoices", invoice.id, membership.schoolId);
        counts.productInvoices += 1;
      }
      counts.imported += 1;
    }

    if (rejections.length > 0) {
      await db.insert(schema.migrationRejections).values(
        rejections.map((item) => ({
          id: uuidv7(input.clock),
          runId,
          sourceSystem,
          sourceCollection: item.sourceCollection,
          sourceId: item.sourceId,
          code: item.code,
          details: item.details ?? {},
          createdAt: now,
        })),
      );
    }
    await db
      .update(schema.migrationRuns)
      .set({ status: "succeeded", counts: persistableCounts(counts, rejectionByCode), completedAt: input.clock.now() })
      .where(eq(schema.migrationRuns.id, runId));
  } catch (error) {
    await db
      .update(schema.migrationRuns)
      .set({
        status: "failed",
        counts: persistableCounts(counts, rejectionByCode),
        errorCode: error instanceof Error ? error.name : "unknown_error",
        completedAt: input.clock.now(),
      })
      .where(eq(schema.migrationRuns.id, runId));
    throw error;
  }

  return { runId, sourceSystem, mode, status: "succeeded", counts, rejectionByCode, rejections };
}
