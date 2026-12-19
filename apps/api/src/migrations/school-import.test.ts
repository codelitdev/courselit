import { describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { importSchoolBundle } from "./school-import.js";

const DOMAIN_ID = "65a000000000000000000001";

function bundle(overrides: Record<string, unknown[]> = {}, domainId = DOMAIN_ID): Bundle {
  const collections: Record<string, unknown[]> = {
    domains: [
      {
        _id: { $oid: DOMAIN_ID },
        name: "moved-school",
        email: "Owner@Example.com",
        settings: {
          title: "Moved School",
          subtitle: "Learn with us",
          currencyISOCode: "inr",
          logo: {
            mediaId: "logo-1",
            file: "https://media.example/logo-1",
            mimeType: "image/png",
            originalFileName: "logo.png",
            size: 1024,
            access: "public",
          },
        },
      },
    ],
    users: [
      {
        _id: { $oid: "65a000000000000000000010" },
        userId: "owner-user",
        domain: { $oid: DOMAIN_ID },
        email: "owner@example.com",
        name: "School Owner",
        permissions: ["course:manage", "site:manage"],
      },
      {
        _id: { $oid: "65a000000000000000000011" },
        userId: "learner-user",
        domain: { $oid: DOMAIN_ID },
        email: "learner@example.com",
        name: "A Learner",
        permissions: ["course:enroll", "media:manage"],
        subscribedToUpdates: true,
        createdAt: { $date: "2025-01-01T00:00:00.000Z" },
        updatedAt: { $date: "2025-02-01T00:00:00.000Z" },
      },
      {
        _id: { $oid: "65a000000000000000000012" },
        userId: "unsubscribed-user",
        domain: { $oid: DOMAIN_ID },
        email: "unsubscribed@example.com",
        name: "Opted Out",
        permissions: ["course:enroll", "media:manage"],
        subscribedToUpdates: false,
      },
    ],
    sequences: [{ _id: { $oid: "65a000000000000000000020" }, domain: { $oid: DOMAIN_ID } }],
    memberships: [
      { _id: { $oid: "65a000000000000000000030" }, entityType: "course", entityId: "c1" },
    ],
    paymentplans: [],
    ...overrides,
  };
  return {
    header: {
      format: "courselit-v0-bundle",
      version: 1,
      createdAt: "2026-12-19T00:00:00.000Z",
      writtenBy: "test",
      source: { domainId, name: "moved-school" },
    },
    collections: new Map(Object.entries(collections)),
    summary: {},
  };
}

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-12-19T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const schools = () => runtime.db.select().from(schema.schools);
  const users = (email: string) =>
    runtime.db.select().from(schema.user).where(eq(schema.user.email, email));
  return { clock, db: runtime.db, schools, users };
}

describe.serial("school import from a bundle", () => {
  it("dry-runs the whole pass, reports it, and writes nothing", async () => {
    const { clock, db, schools, users } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "dry_run",
      oneSchool: true,
    });

    expect(report.status).toBe("checked");
    expect(report.blocking).toEqual([]);
    expect(report.schoolPublicId).toBeNull();
    expect(report.steps.map((step) => step.name)).toEqual([
      "school",
      "learners",
      "products",
      "payment_plans",
      "communities",
      "notifications",
    ]);
    // The learner step sees the school the dry run would create.
    const learners = report.steps.find((step) => step.name === "learners")!;
    expect(learners.counts).toMatchObject({ seen: 3, imported: 2 });
    expect(learners.rejectionByCode).toEqual({ admin_record_requires_admin_import: 1 });
    expect(report.notImported).toEqual({ sequences: 1, memberships: 1 });
    expect(await schools()).toEqual([]);
    expect(await users("owner@example.com")).toEqual([]);
  });

  it("applies it, with v0's owner as the owner, and refuses a second school", async () => {
    const { clock, db, schools, users } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "apply",
      oneSchool: true,
    });

    expect(report.status).toBe("imported");
    const [school] = await schools();
    expect(school).toMatchObject({
      subdomain: "moved-school",
      publicId: report.schoolPublicId,
      name: "Moved School",
      currency: "INR",
    });
    const [website] = await db
      .select()
      .from(schema.websiteSettings)
      .where(eq(schema.websiteSettings.schoolId, school!.id));
    expect(website).toMatchObject({
      title: "Moved School",
      subtitle: "Learn with us",
      logo: { url: "https://media.example/logo-1", fileName: "logo.png" },
    });
    // The logo stays in MediaLit under the v0 school's subdomain.
    const [logo] = await db
      .select()
      .from(schema.media)
      .where(eq(schema.media.schoolId, school!.id));
    expect(logo).toMatchObject({ mediaLitId: "logo-1", mediaLitGroup: "moved-school" });
    const [owner] = await users("owner@example.com");
    expect(owner).toMatchObject({ name: "School Owner", emailVerified: true });
    const [membership] = await db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.schoolId, school!.id));
    expect(membership?.isOwner).toBe(true);
    const [selected] = await db
      .select()
      .from(schema.selectedSchools)
      .where(eq(schema.selectedSchools.userId, owner!.id));
    expect(selected?.schoolId).toBe(school!.id);
    expect(await users("learner@example.com")).toHaveLength(1);

    // Set up already: no setup wizard, checklist or resume prompt.
    const [onboarding] = await db
      .select()
      .from(schema.schoolOnboarding)
      .where(eq(schema.schoolOnboarding.schoolId, school!.id));
    expect(onboarding).toMatchObject({
      status: "complete",
      checklistHidden: true,
      resumePromptHidden: true,
    });

    // Its SendLit team is queued, and each learner's v0 choice goes to it.
    const jobs = await db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.schoolId, school!.id));
    expect(jobs.filter((job) => job.type === "provision_sendlit")).toHaveLength(1);
    const accounts = await db
      .select({ id: schema.schoolAccounts.id, email: schema.schoolAccounts.email })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.schoolId, school!.id));
    const syncFor = (email: string) => {
      const id = accounts.find((account) => account.email === email)?.id;
      return jobs.find(
        (job) =>
          job.type === "sync_sendlit_contact" &&
          (job.payload as { schoolAccountId?: string }).schoolAccountId === id,
      )?.payload;
    };
    expect(syncFor("learner@example.com")).toMatchObject({
      subscribed: true,
      consent: { source: "courselit_v0_migration", actor: "app" },
    });
    expect(syncFor("unsubscribed@example.com")).toMatchObject({
      subscribed: false,
      consent: { source: "courselit_v0_migration" },
    });

    const again = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "apply",
      oneSchool: true,
    });
    expect(again.status).toBe("blocked");
    expect(again.blocking.map((item) => item.code)).toEqual(["school_exists"]);
    expect(await schools()).toHaveLength(1);
  });

  it("finds the v0 owner as the author of their courses and plans", async () => {
    const { clock, db } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        courses: [
          {
            _id: { $oid: "65a000000000000000000040" },
            courseId: "owner-course",
            domain: { $oid: DOMAIN_ID },
            title: "The owner's course",
            slug: "owners-course",
            type: "course",
            creatorId: "owner-user",
            published: true,
            privacy: "public",
            groups: [],
            lessons: [],
            defaultPaymentPlan: "owner-plan",
            createdAt: "2025-01-01T00:00:00.000Z",
            updatedAt: "2025-01-01T00:00:00.000Z",
          },
        ],
        paymentplans: [
          {
            planId: "owner-plan",
            domain: { $oid: DOMAIN_ID },
            entityId: "owner-course",
            entityType: "course",
            userId: "owner-user",
            name: "Free",
            type: "free",
            archived: false,
            internal: false,
          },
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });
    const products = report.steps.find((step) => step.name === "products")!;
    expect(products.rejectionByCode).toEqual({});
    expect(products.counts).toMatchObject({ imported: 1 });
    const [owner] = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, "owner@example.com"));
    const [product] = await db.select().from(schema.products);
    expect(product?.createdBy).toBe(owner!.id);
    const plans = report.steps.find((step) => step.name === "payment_plans")!;
    expect(plans.rejections).toEqual([]);
    expect(plans.counts).toMatchObject({ imported: 1 });
  });

  it("rolls everything back when the school is blocked", async () => {
    const { clock, db, schools, users } = await setup();
    // Cloud: other schools may exist, but not one with this address.
    await importSchoolBundle(db, {
      bundle: bundle({
        domains: [{ _id: { $oid: "65a0000000000000000000ff" }, name: "moved-school", email: "someone@example.com" }],
        users: [],
      }, "65a0000000000000000000ff"),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    const report = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    expect(report.status).toBe("blocked");
    expect(report.blocking.map((item) => item.code)).toEqual(["host_taken"]);
    expect(await schools()).toHaveLength(1);
    expect(await users("owner@example.com")).toEqual([]);
    expect(await users("learner@example.com")).toEqual([]);
  });

  it("blocks a bundle whose school isn't the one it names, or has no owner", async () => {
    const { clock, db } = await setup();
    const mismatch = await importSchoolBundle(db, {
      bundle: bundle({}, "65a0000000000000000000aa"),
      clock,
      mode: "dry_run",
      oneSchool: true,
    });
    expect(mismatch.blocking.map((item) => item.code)).toEqual(["bundle_school_mismatch"]);

    const ownerless = await importSchoolBundle(db, {
      bundle: bundle({ domains: [{ _id: { $oid: DOMAIN_ID }, name: "moved-school" }] }),
      clock,
      mode: "dry_run",
      oneSchool: true,
    });
    expect(ownerless.blocking.map((item) => item.code)).toEqual(["owner_unknown"]);
  });

  it("warns when the owner isn't the installation's admin email", async () => {
    const { clock, db } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "dry_run",
      oneSchool: true,
      superAdminEmail: "admin@example.com",
    });
    expect(report.status).toBe("checked");
    expect(report.warnings.map((item) => item.code)).toEqual(["owner_not_super_admin"]);
  });
});
