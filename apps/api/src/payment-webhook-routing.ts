import { type AnyColumn, eq, inArray, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * Finds the schools a payment provider's event may be about, before its
 * signature can be checked: every school registers the same webhook address,
 * and each has its own signing secret. The caller accepts the event for the
 * first school whose secret verifies it.
 *
 * Nothing here is trusted yet, so the work is bounded: a fixed number of
 * references is read from the event, and one query looks them all up.
 */

/** Real events are far smaller; the rest of an oversized one isn't read. */
const MAX_OBJECTS = 1_000;
const MAX_DEPTH = 10;
const MAX_REFERENCES = 50;
const MAX_REFERENCE_LENGTH = 200;
const MAX_SCHOOLS = 10;

const METADATA_KEYS = new Set(["metadata", "custom_data", "notes"]);
/** A provider's ids for payments, orders, checkouts and subscriptions. */
const PROVIDER_ID_KEYS = new Set([
  "id",
  "payment_id",
  "payment_intent",
  "order_id",
  "transaction_id",
  "subscription",
  "subscription_id",
]);
const INVOICE_ID_KEYS = new Set(["id", "invoice", "invoice_id"]);

export type WebhookReferences = {
  /** Public ids from the metadata CourseLit attached to the purchase. */
  schoolIds: string[];
  checkoutIds: string[];
  /**
   * The same from the notes of a Razorpay payment, which the buyer's browser
   * can add to, so they are considered last.
   */
  payerSchoolIds: string[];
  payerCheckoutIds: string[];
  providerIds: string[];
  invoiceIds: string[];
};

/** A nullable id column the query only returns when it matched. */
const textColumn = (column: AnyColumn) => sql<string>`${column}`;

function add(list: Set<string>, value: unknown) {
  if (typeof value !== "string" || !value || value.length > MAX_REFERENCE_LENGTH)
    return;
  if (list.size < MAX_REFERENCES) list.add(value);
}

/**
 * The references an event carries, nearest the top of the body first. Lists
 * (an invoice's lines, a subscription's items) aren't read.
 */
export function webhookReferences(event: unknown): WebhookReferences {
  const schoolIds = new Set<string>();
  const checkoutIds = new Set<string>();
  const payerSchoolIds = new Set<string>();
  const payerCheckoutIds = new Set<string>();
  const providerIds = new Set<string>();
  const invoiceIds = new Set<string>();
  const queue: Array<{ value: object; depth: number; payment: boolean }> = [];
  const enqueue = (value: unknown, depth: number, payment: boolean) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (depth <= MAX_DEPTH && queue.length < MAX_OBJECTS) {
      queue.push({ value, depth, payment });
    }
  };
  enqueue(event, 0, false);
  for (let index = 0; index < queue.length; index += 1) {
    const { value, depth, payment } = queue[index]!;
    for (const [key, item] of Object.entries(value)) {
      if (METADATA_KEYS.has(key)) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const metadata = item as Record<string, unknown>;
        add(payment ? payerSchoolIds : schoolIds, metadata.courselit_school_id);
        const checkouts = payment ? payerCheckoutIds : checkoutIds;
        add(checkouts, metadata.courselit_checkout_id);
        add(checkouts, metadata.courselit_community_checkout_id);
        continue;
      }
      if (PROVIDER_ID_KEYS.has(key)) add(providerIds, item);
      if (INVOICE_ID_KEYS.has(key)) add(invoiceIds, item);
      enqueue(item, depth + 1, payment || key === "payment");
    }
  }
  return {
    schoolIds: [...schoolIds],
    checkoutIds: [...checkoutIds],
    payerSchoolIds: [...payerSchoolIds],
    payerCheckoutIds: [...payerCheckoutIds],
    providerIds: [...providerIds],
    invoiceIds: [...invoiceIds],
  };
}

/**
 * The schools (internal ids) an event may belong to, most likely first: the
 * one CourseLit's metadata names, then every school with a recorded checkout,
 * payment, subscription or invoice the event mentions.
 */
export async function webhookSchoolCandidates(
  db: AppDb,
  rawBody: string,
): Promise<string[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return [];
  }
  const references = webhookReferences(parsed);
  const { providerIds, invoiceIds } = references;
  const schoolIds = [...references.schoolIds, ...references.payerSchoolIds];
  const checkoutIds = [...references.checkoutIds, ...references.payerCheckoutIds];
  if (
    ![schoolIds, checkoutIds, providerIds, invoiceIds].some((ids) => ids.length > 0)
  ) {
    return [];
  }
  const { schools } = schema;
  const product = schema.storefrontCheckoutAttempts;
  const community = schema.communityCheckoutAttempts;
  // Each branch matches a unique column, so it finds at most one row per id.
  const rows = await unionAll(
    db
      .select({ schoolId: schools.id, reference: schools.publicId })
      .from(schools)
      .where(inArray(schools.publicId, schoolIds)),
    db
      .select({ schoolId: product.schoolId, reference: product.publicId })
      .from(product)
      .where(inArray(product.publicId, checkoutIds)),
    db
      .select({ schoolId: community.schoolId, reference: community.publicId })
      .from(community)
      .where(inArray(community.publicId, checkoutIds)),
    db
      .select({
        schoolId: product.schoolId,
        reference: schema.storefrontPayments.providerPaymentId,
      })
      .from(schema.storefrontPayments)
      .innerJoin(product, eq(product.id, schema.storefrontPayments.checkoutId))
      .where(inArray(schema.storefrontPayments.providerPaymentId, providerIds)),
    db
      .select({
        schoolId: community.schoolId,
        reference: schema.communityPayments.providerPaymentId,
      })
      .from(schema.communityPayments)
      .innerJoin(community, eq(community.id, schema.communityPayments.checkoutId))
      .where(inArray(schema.communityPayments.providerPaymentId, providerIds)),
    db
      .select({
        schoolId: product.schoolId,
        reference: schema.storefrontSubscriptions.providerSubscriptionId,
      })
      .from(schema.storefrontSubscriptions)
      .innerJoin(product, eq(product.id, schema.storefrontSubscriptions.checkoutId))
      .where(
        inArray(schema.storefrontSubscriptions.providerSubscriptionId, providerIds),
      ),
    db
      .select({
        schoolId: community.schoolId,
        reference: schema.communitySubscriptions.providerSubscriptionId,
      })
      .from(schema.communitySubscriptions)
      .innerJoin(community, eq(community.id, schema.communitySubscriptions.checkoutId))
      .where(
        inArray(schema.communitySubscriptions.providerSubscriptionId, providerIds),
      ),
    // A Razorpay order or subscription id is the checkout's provider id; events
    // such as `payment.captured` carry only that, without notes.
    db
      .select({
        schoolId: product.schoolId,
        reference: textColumn(product.providerCheckoutId),
      })
      .from(product)
      .where(inArray(product.providerCheckoutId, providerIds)),
    db
      .select({
        schoolId: community.schoolId,
        reference: textColumn(community.providerCheckoutId),
      })
      .from(community)
      .where(inArray(community.providerCheckoutId, providerIds)),
    // A Stripe charge for a subscription's first invoice carries neither
    // metadata nor the id its payment was recorded under, only the invoice.
    db
      .select({
        schoolId: product.schoolId,
        reference: textColumn(schema.storefrontInvoices.providerInvoiceId),
      })
      .from(schema.storefrontInvoices)
      .innerJoin(product, eq(product.id, schema.storefrontInvoices.checkoutId))
      .where(inArray(schema.storefrontInvoices.providerInvoiceId, invoiceIds)),
    db
      .select({
        schoolId: community.schoolId,
        reference: textColumn(schema.communityInvoices.providerInvoiceId),
      })
      .from(schema.communityInvoices)
      .innerJoin(community, eq(community.id, schema.communityInvoices.checkoutId))
      .where(inArray(schema.communityInvoices.providerInvoiceId, invoiceIds)),
  );
  const schoolsByReference = new Map<string, string[]>();
  for (const row of rows) {
    schoolsByReference.set(row.reference, [
      ...(schoolsByReference.get(row.reference) ?? []),
      row.schoolId,
    ]);
  }
  const candidates = new Set<string>();
  for (const reference of [
    ...references.schoolIds,
    ...references.checkoutIds,
    ...providerIds,
    ...invoiceIds,
    ...references.payerSchoolIds,
    ...references.payerCheckoutIds,
  ]) {
    for (const schoolId of schoolsByReference.get(reference) ?? []) {
      candidates.add(schoolId);
    }
  }
  return [...candidates].slice(0, MAX_SCHOOLS);
}
