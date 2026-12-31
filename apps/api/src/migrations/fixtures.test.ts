/**
 * The made-up 0.74 databases (`@courselit/migration-bundle/fixtures`) moved
 * whole: bundle format, every importer, and the read-back.
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  fixtureBundle,
  migrationsSkipped,
  multiTenant,
  singleTenant,
  type V0Database,
} from "@courselit/migration-bundle/fixtures";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { productSales } from "../checkout-items.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "../runtime.js";
import type { AppDb } from "../types.js";
import { importSchoolBundle } from "./school-import.js";
import { upgradeV0Bundle } from "./v0-upgrade.js";

/** What the export leaves behind (packages/cli/src/migrate/export.ts). */
const SIGN_IN_STATE = ["sessions", "accounts", "apikeys"];

const openRuntimes: Runtime[] = [];

afterEach(async () => {
  // Newest first: each runtime restores the `fetch` it wrapped.
  for (const runtime of openRuntimes.splice(0).reverse()) await runtime.close();
});

async function move(database: V0Database, name: string) {
  const clock = freezeRuntimeClock(new Date("2026-12-22T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  openRuntimes.push(runtime);
  const bundle = await fixtureBundle(database, name, { omit: SIGN_IN_STATE });
  const report = await importSchoolBundle(runtime.db, { bundle, clock, mode: "apply", oneSchool: true });
  return { db: runtime.db, report };
}

const sorted = <T>(rows: T[]) => rows.map((row) => JSON.stringify(row)).sort();

/** The moved school as a learner and its owner see it, without generated IDs. */
async function outcome(db: AppDb) {
  const products = await db
    .select({ title: schema.products.title, status: schema.products.status })
    .from(schema.products);
  // What the product cards and analytics show as sales.
  const productRows = await db
    .select({ id: schema.products.id, schoolId: schema.products.schoolId, title: schema.products.title })
    .from(schema.products);
  const sales: Record<string, number> = {};
  for (const product of productRows) {
    const rows = await productSales(db, { schoolId: product.schoolId, productIds: [product.id], currency: "USD" });
    const total = rows.reduce((sum, row) => sum + row.amountMinor, 0);
    if (total > 0) sales[product.title] = total;
  }
  const lessons = await db
    .select({
      title: schema.lessons.title,
      status: schema.lessons.status,
      requiresEnrollment: schema.lessons.requiresEnrollment,
    })
    .from(schema.lessons);
  const plans = await db
    .select({
      entityType: schema.storefrontPlans.entityType,
      name: schema.storefrontPlans.name,
      amountMinor: schema.storefrontPlans.amountMinor,
    })
    .from(schema.storefrontPlans);
  const access = await db
    .select({
      email: schema.schoolAccounts.email,
      entityType: schema.learnerMemberships.entityType,
      status: schema.learnerMemberships.status,
    })
    .from(schema.learnerMemberships)
    .innerJoin(schema.schoolAccounts, eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId));
  const invoices = await db
    .select({
      currency: schema.storefrontInvoices.currency,
      amountMinor: schema.storefrontInvoices.amountMinor,
      status: schema.storefrontInvoices.status,
    })
    .from(schema.storefrontInvoices);
  const reactions = await db
    .select({ entityType: schema.communityReactions.entityType, emoji: schema.communityReactions.emoji })
    .from(schema.communityReactions);
  const progress = await db.select({ id: schema.lessonProgress.id }).from(schema.lessonProgress);
  const accounts = await db.select({ email: schema.schoolAccounts.email }).from(schema.schoolAccounts);
  return {
    products: sorted(products),
    lessons: sorted(lessons),
    plans: sorted(plans),
    access: sorted(access),
    invoices: sorted(invoices),
    reactions: sorted(reactions),
    sales,
    lessonsCompleted: progress.length,
    accounts: accounts.map((row) => row.email).sort(),
  };
}

const stepCounts = (report: Awaited<ReturnType<typeof move>>["report"]) =>
  Object.fromEntries(
    report.steps.filter((step) => step.name !== "older_data").map((step) => [step.name, step.counts]),
  );

describe.serial("the made-up 0.74 databases", () => {
  it("move a self-hosted 0.74's one school whole", async () => {
    const { db, report } = await move(singleTenant, "brushstrokes");

    expect(report.status).toBe("imported");
    expect(report.blocking).toEqual([]);
    for (const step of report.steps) expect({ [step.name]: step.rejectionByCode }).toEqual({ [step.name]: {} });
    expect(report.steps.map((step) => step.name)).not.toContain("older_data");
    // The checkout a learner left took no money and gave no access.
    expect(report.notImported).toEqual({ purchases: 1 });
    expect(report.verification?.passed).toBe(true);
    expect(report.verification?.money).toEqual({ USD: { expected: 4900, imported: 4900 } });

    const moved = await outcome(db);
    // The paid course's sale counts in revenue, as it did in 0.74.
    expect(moved.sales).toEqual({ "Watercolor Basics": 4900 });
    expect(moved.products).toEqual(
      sorted([
        { title: "Watercolor Basics", status: "published" },
        { title: "Color Theory Primer", status: "published" },
        { title: "Oil Painting (coming soon)", status: "draft" },
      ]),
    );
    expect(moved.lessons.every((lesson) => lesson.includes('"status":"published"'))).toBe(true);
    expect(moved.access).toEqual(
      sorted([
        { email: "bea@learners.example.test", entityType: "product", status: "active" },
        { email: "finn@learners.example.test", entityType: "product", status: "active" },
        { email: "mia@learners.example.test", entityType: "community", status: "active" },
        { email: "olive@brushstrokes.example.test", entityType: "community", status: "active" },
      ]),
    );
    expect(moved.invoices).toEqual(sorted([{ currency: "USD", amountMinor: 4900, status: "paid" }]));
    expect(moved.reactions).toHaveLength(4);
    expect(moved.lessonsCompleted).toBe(4);
  });

  it("move one school of a hosted 0.74, without its neighbours", async () => {
    const { db, report } = await move(multiTenant, "riverside-yoga");

    expect(report.status).toBe("imported");
    expect(report.verification?.passed).toBe(true);
    const moved = await outcome(db);
    // Bea learns in two schools; only her account here moves, once.
    expect(moved.accounts).toEqual([
      "bea@learners.example.test",
      "ned@learners.example.test",
      "ravi@riverside.example.test",
      "sam@learners.example.test",
      "teammate@ry.example.test",
      "uma@learners.example.test",
    ]);
    expect(moved.products).toHaveLength(3);
    const [school] = await db.select({ name: schema.schools.name }).from(schema.schools);
    expect(school?.name).toBe("Riverside Yoga");

    const other = await move(multiTenant, "brushstrokes");
    expect(other.report.verification?.passed).toBe(true);
    expect((await outcome(other.db)).accounts).not.toContain("ravi@riverside.example.test");
  });

  it("move a school that skipped 0.74's data migrations to the same school", async () => {
    const current = await move(singleTenant, "brushstrokes");
    const old = await move(migrationsSkipped, "brushstrokes");

    expect(old.report.status).toBe("imported");
    expect(old.report.verification?.passed).toBe(true);
    expect(old.report.steps[0]).toMatchObject({
      name: "older_data",
      counts: {
        links_to_products: 1,
        plans_linked: 1,
        plans_created: 2,
        memberships_from_purchases: 2,
        invoices_from_purchases: 1,
        hero_video_links: 1,
        sample_media_removed: 1,
        newsletter_settings_copied: 1,
        emails_to_blocks: 3,
        lessons_published: 4,
        community_slugs_from_pages: 1,
        reactions_from_likes: 4,
      },
    });
    expect(stepCounts(old.report)).toEqual(stepCounts(current.report));
    expect(old.report.notImported).toEqual(current.report.notImported);
    expect(old.report.verification?.money).toEqual(current.report.verification?.money);
    expect(await outcome(old.db)).toEqual(await outcome(current.db));
  });

  it("leave a school that ran 0.74's data migrations as it is", async () => {
    const bundle = await fixtureBundle(singleTenant, "brushstrokes", { omit: SIGN_IN_STATE });
    expect(upgradeV0Bundle(bundle).counts).toEqual({});

    const old = await fixtureBundle(migrationsSkipped, "brushstrokes", { omit: SIGN_IN_STATE });
    const before = JSON.stringify([...old.collections]);
    upgradeV0Bundle(old);
    expect(JSON.stringify([...old.collections])).toBe(before);
  });
});
