/**
 * Checks an import against its bundle (docs/cli.md, section 4.1, step 4).
 *
 * The steps count what they believe they wrote. This reads the database
 * again, inside the import's transaction, and compares it with the bundle:
 *
 * - every mapping points at a row that exists, in the school;
 * - every v0 learner, course, lesson, enrolment, community membership, quiz
 *   attempt, certificate and paid invoice moved, or was rejected with a reason;
 * - access: an active v0 enrolment or community membership is active here,
 *   unless the step warned that it couldn't be;
 * - progress: each learner's completed lessons on a course;
 * - money: each paid invoice's amount and currency, on the invoice and its
 *   payment, its checkout's line (what revenue adds up), and the totals per
 *   currency;
 * - unsubscribes: someone who unsubscribed on v0 is queued as unsubscribed.
 *
 * A failed check blocks the import, which rolls it back. Failures name v0
 * IDs and codes, never personal data.
 */
import { majorToMinor } from "@courselit/api-contract/money";
import type { Bundle } from "@courselit/migration-bundle";
import { and, eq, getTableName, inArray, is, isNotNull, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { isV0BlogPost } from "./blog-posts.js";

type JsonRecord = Record<string, unknown>;

export type VerificationFailure = {
  code: string;
  /** The v0 record's ID, or the 1.0 table for a mapping check. */
  sourceId: string | null;
  details?: Record<string, string | number | boolean | null>;
};

export type VerificationCheck = {
  name: string;
  /** Records compared. */
  checked: number;
  failed: number;
  /** The first failures, enough to find the cause. */
  failures: VerificationFailure[];
};

export type Verification = {
  passed: boolean;
  checks: VerificationCheck[];
  /** Paid invoices per currency, in minor units: the bundle's and what was written. */
  money: Record<string, { expected: number; imported: number }>;
};

/** Failures listed per check; the count covers the rest. */
const FAILURES_LISTED = 20;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function idOf(value: unknown): string | null {
  const record = asRecord(value);
  if (record && typeof record.$oid === "string") return record.$oid;
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function firstId(record: JsonRecord, ...keys: string[]): string | null {
  for (const key of keys) {
    const id = idOf(record[key]);
    if (id) return id;
  }
  return null;
}

function entityType(record: JsonRecord): string {
  return typeof record.entityType === "string" ? record.entityType.toLowerCase() : "";
}

class Check {
  readonly result: VerificationCheck;
  constructor(name: string) {
    this.result = { name, checked: 0, failed: 0, failures: [] };
  }
  count(n = 1) {
    this.result.checked += n;
  }
  fail(code: string, sourceId: string | null, details?: VerificationFailure["details"]) {
    this.result.failed += 1;
    if (this.result.failures.length < FAILURES_LISTED) {
      this.result.failures.push({ code, sourceId, ...(details ? { details } : {}) });
    }
  }
}

/** Schema tables by their export name and their SQL name, as mappings name them. */
function tablesByName(): Map<string, PgTable> {
  const tables = new Map<string, PgTable>();
  for (const [name, value] of Object.entries(schema)) {
    if (!is(value, PgTable)) continue;
    tables.set(name, value);
    tables.set(getTableName(value), value);
  }
  return tables;
}

export async function verifySchoolImport(
  db: AppDb,
  input: {
    bundle: Bundle;
    schoolId: string;
    /** Every step's rejections: a rejected record is accounted for. */
    rejectedIds: ReadonlySet<string>;
    /** Every step's warnings, by v0 record: some explain a difference. */
    warnings: ReadonlyArray<{ sourceId: string | null; code: string }>;
  },
): Promise<Verification> {
  const all = (name: string) =>
    (input.bundle.collections.get(name) ?? []).map(asRecord).filter((r): r is JsonRecord => r !== null);
  const warned = (sourceId: string, code: string) =>
    input.warnings.some((item) => item.sourceId === sourceId && item.code === code);

  const mappingRows = await db
    .select({
      sourceCollection: schema.migrationMappings.sourceCollection,
      sourceId: schema.migrationMappings.sourceId,
      targetTable: schema.migrationMappings.targetTable,
      targetId: schema.migrationMappings.targetId,
    })
    .from(schema.migrationMappings)
    .where(eq(schema.migrationMappings.schoolId, input.schoolId));
  const mapped = new Map<string, string>();
  for (const row of mappingRows) {
    mapped.set(`${row.sourceCollection}:${row.sourceId}:${row.targetTable}`, row.targetId);
  }
  const target = (collection: string, sourceId: string, table: string) =>
    mapped.get(`${collection}:${sourceId}:${table}`) ?? null;
  const accounted = (
    check: Check,
    sourceId: string | null,
    targets: ReadonlyArray<readonly [collection: string, table: string]>,
  ): string | null => {
    check.count();
    if (!sourceId) {
      check.fail("record_without_id", null);
      return null;
    }
    for (const [collection, table] of targets) {
      const id = target(collection, sourceId, table);
      if (id) return id;
    }
    if (!input.rejectedIds.has(sourceId)) check.fail("not_moved_or_rejected", sourceId);
    return null;
  };

  const checks: Check[] = [];
  const add = (name: string) => {
    const check = new Check(name);
    checks.push(check);
    return check;
  };

  // 1. Every mapping points at a row that exists, in this school.
  const mappings = add("mappings_resolve");
  const tables = tablesByName();
  const byTable = new Map<string, string[]>();
  for (const row of mappingRows) {
    byTable.set(row.targetTable, [...(byTable.get(row.targetTable) ?? []), row.targetId]);
  }
  for (const [name, ids] of byTable) {
    mappings.count(ids.length);
    const table = tables.get(name);
    const columns = table ? (table as unknown as Record<string, unknown>) : null;
    const idColumn = columns?.id;
    if (!table || !idColumn) {
      mappings.fail("unknown_target_table", name);
      continue;
    }
    const found = new Set<string>();
    for (let start = 0; start < ids.length; start += 1000) {
      const slice = ids.slice(start, start + 1000);
      const rows = (await db
        .select({ id: sql<string>`${idColumn}::text` })
        .from(table)
        .where(sql`${idColumn}::text in ${slice}`)) as Array<{ id: string }>;
      for (const row of rows) found.add(row.id);
    }
    const missing = ids.filter((id) => !found.has(id));
    for (const _ of missing) mappings.fail("mapping_target_missing", name);
  }

  // 2. People.
  const learners = add("learners");
  const accountOf = new Map<string, string>();
  for (const user of all("users")) {
    const sourceId = firstId(user, "userId", "_id", "id");
    const account = accounted(learners, sourceId, [["users", "school_accounts"]]);
    if (sourceId && account) accountOf.set(sourceId, account);
  }

  // 3. Unsubscribes carry over exactly.
  const unsubscribes = add("unsubscribes");
  const optedOut = all("users")
    .filter((user) => user.subscribedToUpdates === false)
    .map((user) => accountOf.get(firstId(user, "userId", "_id", "id") ?? ""))
    .filter((id): id is string => Boolean(id));
  if (optedOut.length > 0) {
    const jobs = await db
      .select({ payload: schema.integrationOutboxJobs.payload })
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, input.schoolId),
          eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
          eq(schema.integrationOutboxJobs.status, "pending"),
        ),
      );
    const queued = new Map<string, JsonRecord>();
    for (const job of jobs) {
      const payload = asRecord(job.payload);
      if (typeof payload?.schoolAccountId === "string") queued.set(payload.schoolAccountId, payload);
    }
    const sourceOf = new Map([...accountOf].map(([source, account]) => [account, source]));
    for (const account of optedOut) {
      unsubscribes.count();
      const payload = queued.get(account);
      if (!payload || payload.subscribed !== false) {
        unsubscribes.fail(payload ? "subscribed" : "choice_not_queued", sourceOf.get(account) ?? null);
      }
    }
  }

  // 4. Courses, blog posts and lessons.
  const courses = add("courses");
  const productOf = new Map<string, string>();
  for (const course of all("courses")) {
    const sourceId = firstId(course, "_id", "id", "courseId");
    const blog = isV0BlogPost(course);
    const id = accounted(courses, sourceId, [["courses", blog ? "blog_posts" : "products"]]);
    // Enrolments and lessons name a course by its `courseId`.
    const courseId = idOf(course.courseId) ?? sourceId;
    if (id && courseId && !blog) productOf.set(courseId, id);
  }
  const lessons = add("lessons");
  for (const lesson of all("lessons")) {
    const courseId = idOf(lesson.courseId);
    // A lesson of a course that didn't move is that course's rejection.
    if (!courseId || !productOf.has(courseId)) continue;
    accounted(lessons, firstId(lesson, "lessonId", "_id", "id"), [["lessons", "lessons"]]);
  }

  // 5. Access: enrolments and community memberships.
  const access = add("access");
  const activeIn = new Map<string, string>();
  const membershipTargets: Array<{ sourceId: string; membershipId: string; v0Status: string; included: boolean }> = [];
  for (const membership of all("memberships")) {
    const type = entityType(membership);
    if (type !== "course" && type !== "community") continue;
    const sourceId = firstId(membership, "membershipId", "_id", "id");
    const id = accounted(access, sourceId, [
      ["memberships", "learnerMemberships"],
      ["communityMemberships", "learnerMemberships"],
    ]);
    if (!sourceId || !id) continue;
    const v0Status = typeof membership.status === "string" ? membership.status.toLowerCase() : "pending";
    membershipTargets.push({ sourceId, membershipId: id, v0Status, included: membership.isIncludedInPlan === true });
  }
  if (membershipTargets.length > 0) {
    const ids = [...new Set(membershipTargets.map((item) => item.membershipId))];
    for (let start = 0; start < ids.length; start += 1000) {
      const rows = await db
        .select({ id: schema.learnerMemberships.id, status: schema.learnerMemberships.status })
        .from(schema.learnerMemberships)
        .where(
          and(
            inArray(schema.learnerMemberships.id, ids.slice(start, start + 1000)),
            eq(schema.learnerMemberships.schoolId, input.schoolId),
          ),
        );
      for (const row of rows) activeIn.set(row.id, row.status);
    }
  }
  for (const item of membershipTargets) {
    const status = activeIn.get(item.membershipId);
    if (status === undefined) {
      access.fail("membership_not_in_school", item.sourceId);
    } else if (item.v0Status === "active" && status !== "active") {
      // Access a community plan gave ends when the learner has no community.
      if (!(item.included && warned(item.sourceId, "included_without_community"))) {
        access.fail("access_lost", item.sourceId, { was: item.v0Status, now: status });
      }
    }
  }

  // 6. Progress: completed lessons per learner and course.
  const progress = add("progress");
  const lessonTargets = new Map<string, string>();
  for (const row of mappingRows) {
    if (row.sourceCollection === "lessons" && row.targetTable === "lessons") {
      lessonTargets.set(row.sourceId, row.targetId);
    }
  }
  const lessonProduct = new Map<string, string>();
  if (lessonTargets.size > 0) {
    const ids = [...new Set(lessonTargets.values())];
    for (let start = 0; start < ids.length; start += 1000) {
      const rows = await db
        .select({ id: schema.lessons.id, productId: schema.lessons.productId })
        .from(schema.lessons)
        .where(inArray(schema.lessons.id, ids.slice(start, start + 1000)));
      for (const row of rows) lessonProduct.set(row.id, row.productId);
    }
  }
  const completedRows = await db
    .select({
      lessonId: schema.lessonProgress.lessonId,
      schoolAccountId: schema.learnerMemberships.schoolAccountId,
    })
    .from(schema.lessonProgress)
    .innerJoin(schema.learnerMemberships, eq(schema.learnerMemberships.id, schema.lessonProgress.membershipId))
    .where(and(eq(schema.lessonProgress.schoolId, input.schoolId), isNotNull(schema.lessonProgress.completedAt)));
  const completedBy = new Set(completedRows.map((row) => `${row.schoolAccountId}:${row.lessonId}`));
  const enrolled = new Set(
    all("memberships")
      .filter((membership) => entityType(membership) === "course")
      .filter((membership) => {
        const sourceId = firstId(membership, "membershipId", "_id", "id");
        return Boolean(sourceId && target("memberships", sourceId, "learnerMemberships"));
      })
      .map((membership) => `${idOf(membership.userId)}:${idOf(membership.entityId)}`),
  );
  for (const user of all("users")) {
    const userId = firstId(user, "userId", "_id", "id");
    const account = userId ? accountOf.get(userId) : undefined;
    if (!userId || !account || !Array.isArray(user.purchases)) continue;
    for (const raw of user.purchases) {
      const purchase = asRecord(raw);
      const courseId = idOf(purchase?.courseId);
      const productId = courseId ? productOf.get(courseId) : undefined;
      // Progress moves with an enrolment that moved.
      if (!purchase || !courseId || !productId || !enrolled.has(`${userId}:${courseId}`)) continue;
      const completed = Array.isArray(purchase.completedLessons) ? purchase.completedLessons : [];
      for (const lessonSourceId of new Set(completed.map(idOf).filter((id): id is string => !!id))) {
        const lessonId = lessonTargets.get(lessonSourceId);
        // A lesson deleted on v0, or of another course, is skipped with a warning.
        if (!lessonId || lessonProduct.get(lessonId) !== productId) continue;
        progress.count();
        if (!completedBy.has(`${account}:${lessonId}`)) {
          progress.fail("completed_lesson_missing", userId, { lesson: lessonSourceId });
        }
      }
    }
  }
  const evaluations = add("quiz_attempts");
  for (const evaluation of all("lessonevaluations")) {
    accounted(evaluations, firstId(evaluation, "_id", "id"), [["lessonevaluations", "lessonEvaluations"]]);
  }
  const certificates = add("certificates");
  for (const certificate of all("certificates")) {
    accounted(certificates, firstId(certificate, "certificateId", "_id", "id"), [["certificates", "certificates"]]);
  }

  // 7. Money: paid invoices, one by one and in total.
  const money: Verification["money"] = {};
  const invoices = add("money");
  const imported: Array<{ sourceId: string; table: "storefrontInvoices" | "communityInvoices"; id: string; currency: string; amountMinor: number }> = [];
  for (const invoice of all("invoices")) {
    if (invoice.status !== "paid") continue;
    const sourceId = firstId(invoice, "invoiceId", "_id", "id");
    const currency = typeof invoice.currencyISOCode === "string" ? invoice.currencyISOCode.toUpperCase() : null;
    const amount = typeof invoice.amount === "number" ? invoice.amount : null;
    const amountMinor = currency && amount !== null ? majorToMinor(amount, currency) : null;
    if (currency && amountMinor !== null) {
      money[currency] ??= { expected: 0, imported: 0 };
      money[currency].expected += amountMinor;
    }
    const storefront = sourceId ? target("invoices", sourceId, "storefrontInvoices") : null;
    const community = sourceId ? target("invoices", sourceId, "communityInvoices") : null;
    const id = accounted(invoices, sourceId, [["invoices", storefront ? "storefrontInvoices" : "communityInvoices"]]);
    if (!sourceId || !id) {
      // A rejected invoice isn't part of what moved.
      if (currency && amountMinor !== null) money[currency]!.expected -= amountMinor;
      continue;
    }
    if (!currency || amountMinor === null) {
      invoices.fail("amount_unreadable", sourceId);
      continue;
    }
    imported.push({ sourceId, table: storefront ? "storefrontInvoices" : community ? "communityInvoices" : "storefrontInvoices", id, currency, amountMinor });
  }
  for (const item of imported) {
    const [invoiceTable, paymentTable] =
      item.table === "storefrontInvoices"
        ? ([schema.storefrontInvoices, schema.storefrontPayments] as const)
        : ([schema.communityInvoices, schema.communityPayments] as const);
    const [row] = await db
      .select({
        currency: invoiceTable.currency,
        amountMinor: invoiceTable.amountMinor,
        status: invoiceTable.status,
        paymentCurrency: paymentTable.currency,
        paymentAmountMinor: paymentTable.amountMinor,
        paymentStatus: paymentTable.status,
        checkoutId: invoiceTable.checkoutId,
      })
      .from(invoiceTable)
      .leftJoin(paymentTable, eq(paymentTable.id, invoiceTable.paymentId))
      .where(eq(invoiceTable.id, item.id))
      .limit(1);
    if (!row) continue; // mappings_resolve reports it.
    if (row.currency === item.currency && row.status === "paid") {
      money[item.currency]!.imported += row.amountMinor;
    }
    if (row.currency !== item.currency || row.amountMinor !== item.amountMinor || row.status !== "paid") {
      invoices.fail("invoice_differs", item.sourceId, {
        expected: item.amountMinor,
        found: row.amountMinor,
        currency: row.currency,
      });
    } else if (
      row.paymentCurrency !== item.currency ||
      row.paymentAmountMinor !== item.amountMinor ||
      row.paymentStatus !== "succeeded"
    ) {
      invoices.fail("payment_differs", item.sourceId, {
        expected: item.amountMinor,
        found: row.paymentAmountMinor ?? null,
      });
    } else if (!row.checkoutId) {
      invoices.fail("sale_not_counted", item.sourceId);
    } else {
      const [line] = await db
        .select({ id: schema.checkoutItems.id })
        .from(schema.checkoutItems)
        .where(
          and(
            item.table === "storefrontInvoices"
              ? eq(schema.checkoutItems.storefrontCheckoutId, row.checkoutId)
              : eq(schema.checkoutItems.communityCheckoutId, row.checkoutId),
            eq(schema.checkoutItems.role, "main"),
          ),
        )
        .limit(1);
      // Without its line, the sale is missing from revenue and analytics.
      if (!line) invoices.fail("sale_not_counted", item.sourceId);
    }
  }
  for (const [currency, totals] of Object.entries(money)) {
    if (totals.expected !== totals.imported) {
      invoices.fail("total_differs", currency, { expected: totals.expected, imported: totals.imported });
    }
  }

  const results = checks.map((check) => check.result);
  return { passed: results.every((check) => check.failed === 0), checks: results, money };
}
