import { afterEach, describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import { eq } from "drizzle-orm";
import { billingCheckoutAttempts } from "../db/schema/billing.generated.js";
import * as schema from "../db/schema/index.js";
import type { MediaLitAsset } from "../media.js";
import { MediaLitRequestError } from "../media-lit-client.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "../runtime.js";
import { readPublicBillingCatalog, startSchoolCheckout } from "../school-billing.js";
import { evaluateSchoolLifecycle } from "../school-lifecycle.js";
import { schoolPlan } from "../school-plan.js";
import { readLessonQuiz } from "@courselit/lesson-content";
import { importSchoolBundle } from "./school-import.js";
import { verifySchoolImport } from "./verify.js";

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
    emaildeliveries: [{ _id: { $oid: "65a000000000000000000020" }, domain: { $oid: domainId } }],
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

const openRuntimes: Runtime[] = [];

afterEach(async () => {
  // Newest first: each runtime restores the `fetch` it wrapped.
  for (const runtime of openRuntimes.splice(0).reverse()) await runtime.close();
});

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-12-19T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  openRuntimes.push(runtime);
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
      "payments",
      "learners",
      "team",
      "products",
      "blog_posts",
      "payment_plans",
      "certificate_templates",
      "communities",
      "product_discussions",
      "enrolments",
      "invoices",
      "pages",
      "notifications",
      "email_data",
    ]);
    // The learner step sees the school the dry run would create.
    const learners = report.steps.find((step) => step.name === "learners")!;
    expect(learners.counts).toMatchObject({ seen: 3, imported: 2, linked: 1 });
    expect(learners.rejectionByCode).toEqual({});
    const team = report.steps.find((step) => step.name === "team")!;
    expect(team.counts).toMatchObject({ seen: 1, owner: 1, imported: 0 });
    expect(report.notImported).toEqual({ emaildeliveries: 1 });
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
      // Self-hosted: no plan to wait for, and no trial to use up.
      status: "active",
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
    expect(await db.select().from(schema.schoolTrials)).toEqual([]);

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

  it.each([true, false])("moves the owner's own newsletter choice (subscribed: %p)", async (subscribed) => {
    const { clock, db } = await setup();
    const owned = bundle();
    const users = owned.collections.get("users") as Array<Record<string, unknown>>;
    users.find((user) => user.email === "owner@example.com")!.subscribedToUpdates = subscribed;
    const report = await importSchoolBundle(db, { bundle: owned, clock, mode: "apply", oneSchool: true });
    // An unsubscribed owner used to fail the check after the import.
    expect(report.blocking).toEqual([]);
    expect(report.status).toBe("imported");

    const [owner] = await db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "owner@example.com"));
    const syncs = (await db.select().from(schema.integrationOutboxJobs)).filter(
      (job) =>
        job.type === "sync_sendlit_contact" &&
        (job.payload as { schoolAccountId?: string }).schoolAccountId === owner!.id,
    );
    expect(syncs).toHaveLength(1);
    expect(syncs[0]!.payload).toMatchObject({
      subscribed,
      consent: { source: "courselit_v0_migration", actor: "app" },
    });
  });

  it("keeps a hosted school offline until its owner pays, then starts the plan without a trial", async () => {
    const clock = freezeRuntimeClock(new Date("2026-12-19T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "cloud" });
    openRuntimes.push(runtime);
    const { db, billing } = runtime;
    const report = await importSchoolBundle(db, { bundle: bundle(), clock, mode: "apply", oneSchool: false });
    expect(report.status).toBe("imported");
    const school = async () => (await db.select().from(schema.schools))[0]!;
    const { id } = await school();
    expect((await school()).status).toBe("imported");

    // No plan for months: no read-only, no deletion and no email about either.
    const lifecycle = (at: Date) =>
      evaluateSchoolLifecycle(
        { db, billing: billing.billing, mode: "cloud", clock: freezeRuntimeClock(at) },
        id,
      );
    expect(await lifecycle(clock.now())).toBe("unchanged");
    expect(await lifecycle(new Date("2027-03-19T00:00:00.000Z"))).toBe("unchanged");
    expect(await school()).toMatchObject({ status: "imported", graceEndsAt: null });
    expect(
      await db
        .select()
        .from(schema.rateLimitEvents)
        .where(eq(schema.rateLimitEvents.scope, "lifecycle_notice")),
    ).toEqual([]);

    // The owner's checkout has no trial, so the plan is paid from the start.
    const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, "owner@example.com"));
    await billing.billing.verifyRequestedCatalog();
    const catalog = await readPublicBillingCatalog(billing.billing);
    const started = await startSchoolCheckout({
      db,
      billing,
      clock,
      principalId: owner!.id,
      schoolInternalId: id,
      plan: "pro",
      interval: "year",
      catalogRevision: catalog.catalogRevision!,
      returnUrl: "https://app.test/billing",
      session: { id: "session-1", createdAt: clock.now() },
    });
    if (!started.ok) throw new Error(`checkout failed: ${started.error.code}`);
    const [attempt] = await db.select().from(billingCheckoutAttempts);
    expect(attempt!.trialDays).toBe(0);
    const paid = await billing.fake.simulatePayment(attempt!.providerCheckoutSessionId!);
    await billing.billing.ingestWebhook({
      provider: "fake",
      raw: billing.fake.signWebhook(
        JSON.stringify({
          type: "subscription.active",
          data: {
            subscription_id: paid.providerSubscriptionId,
            metadata: { checkoutAttemptId: attempt!.attemptId },
          },
        }),
      ),
    });
    await billing.billing.runWebhookInboxBatch({ workerId: "test-webhooks" });

    expect(await lifecycle(clock.now())).toBe("activated");
    expect((await school()).status).toBe("active");
    expect(
      await schoolPlan({ db, billing: billing.billing, mode: "cloud", clock }, id),
    ).toEqual({ kind: "paid", plan: "pro", status: "active" });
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

  it("blocks a bundle holding another school's records", async () => {
    const { clock, db, schools } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        notifications: [{ _id: { $oid: "65a000000000000000000040" }, domain: { $oid: "65a0000000000000000000ff" } }],
      }),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    expect(report.status).toBe("blocked");
    expect(report.blocking.map((item) => item.code)).toEqual(["records_of_another_school"]);
    expect(await schools()).toEqual([]);
  });

  it("changes nothing in a school imported before, whatever records it names", async () => {
    const { clock, db } = await setup();
    const firstId = "65a0000000000000000000ff";
    const first = await importSchoolBundle(db, {
      bundle: bundle({
        domains: [{ _id: { $oid: firstId }, name: "first-school", email: "first@example.com" }],
        users: [
          { userId: "first-owner", domain: { $oid: firstId }, email: "first@example.com", permissions: ["site:manage"] },
          { userId: "first-learner", domain: { $oid: firstId }, email: "learner@first.example", permissions: ["course:enroll"] },
        ],
        communities: [{ communityId: "first-community", domain: { $oid: firstId }, name: "First", enabled: true }],
      }, firstId),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    expect(first.status).toBe("imported");
    const state = async () => ({
      team: await db.select().from(schema.memberships),
      plans: await db.select().from(schema.storefrontPlans),
      memberships: await db.select().from(schema.learnerMemberships),
      preferences: await db.select().from(schema.learnerNotificationPreferences),
      accounts: await db.select().from(schema.schoolAccounts),
    });
    const before = await state();

    const report = await importSchoolBundle(db, {
      bundle: bundle({
        paymentplans: [{ planId: "stray-plan", entityId: "first-community", entityType: "community", name: "Free", type: "free" }],
        memberships: [
          { membershipId: "stray-enrolment", entityId: "c1", entityType: "course", userId: "first-learner", status: "active" },
        ],
        notificationpreferences: [{ _id: { $oid: "65a000000000000000000041" }, userId: "first-learner", activityType: "community_post_created", channels: [] }],
      }),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    expect(report.status).toBe("imported");
    const rejected = Object.assign({}, ...report.steps.map((step) => step.rejectionByCode));
    expect(rejected).toMatchObject({ source_reference_missing: 1, learner_mapping_missing: 1 });
    const after = await state();
    const firstSchool = before.accounts[0]!.schoolId;
    for (const name of ["team", "plans", "memberships", "preferences", "accounts"] as const) {
      const rows: Array<{ schoolId: string }> = after[name];
      expect(rows.filter((row) => row.schoolId === firstSchool)).toEqual(before[name]);
    }

    // Naming one of its people as this school's own, even twice, imports nothing.
    const person = (id: string) => ({ _id: { $oid: id }, userId: "first-learner", email: "x@example.com", permissions: ["site:manage"] });
    const again = await importSchoolBundle(db, {
      bundle: bundle({
        domains: [{ _id: { $oid: "65a0000000000000000000ee" }, name: "third-school", email: "third@example.com" }],
        users: [person("65a000000000000000000050"), person("65a000000000000000000051")],
        memberships: [
          { membershipId: "stray-membership", entityId: "first-community", entityType: "community", userId: "first-learner", status: "active", role: "moderate" },
        ],
      }, "65a0000000000000000000ee"),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    expect(again.blocking.map((item) => item.code)).toEqual(["verification_failed"]);
    expect(await state()).toEqual(after);
  });

  it("gives the school another address with --subdomain, keeping v0's name as its files' group", async () => {
    const { clock, db, schools } = await setup();
    await importSchoolBundle(db, {
      bundle: bundle({
        domains: [{ _id: { $oid: "65a0000000000000000000ff" }, name: "moved-school", email: "someone@example.com" }],
        users: [],
      }, "65a0000000000000000000ff"),
      clock,
      mode: "apply",
      oneSchool: false,
    });
    const invalid = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "dry_run",
      oneSchool: false,
      subdomain: "No Good",
    });
    expect(invalid.blocking.map((item) => item.code)).toEqual(["invalid_subdomain"]);
    const report = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "apply",
      oneSchool: false,
      subdomain: "Moved-Academy",
    });
    expect(report.blocking).toEqual([]);
    const moved = (await schools()).find((school) => school.subdomain !== "moved-school")!;
    expect(moved.subdomain).toBe("moved-academy");
    const hosts = await db.select().from(schema.schoolHosts).where(eq(schema.schoolHosts.schoolId, moved.id));
    expect(hosts.map((host) => host.hostname)).toEqual(["moved-academy"]);
    const [logo] = await db.select().from(schema.media).where(eq(schema.media.schoolId, moved.id));
    expect(logo?.mediaLitGroup).toBe("moved-school");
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

/**
 * A MediaLit server that holds `files` (media ID → group) and answers like
 * the HTTP client. With `failWith`, its first `failures` answers (all, by
 * default) are that status, a 429 asking to wait 30 seconds.
 */
function mediaLitHolding(files: Record<string, string | null>, failWith?: number, failures = Number.POSITIVE_INFINITY) {
  const asked: string[] = [];
  let failed = 0;
  return {
    asked,
    getAsset: async ({ mediaLitId }: { schoolId: string; mediaLitId: string }) => {
      asked.push(mediaLitId);
      if (failWith && failed < failures) {
        failed += 1;
        throw new MediaLitRequestError(failWith, failWith === 429 ? 30 : null);
      }
      const group = files[mediaLitId];
      if (group === undefined) throw new Error("medialit_request_failed_404");
      return {
        mediaLitId,
        group,
        canonicalUrl: `https://cdn.medialit.example/${mediaLitId}`,
        thumbnailUrl: null,
        fileName: "file",
        mimeType: "image/png",
        byteSize: 1024,
        width: null,
        height: null,
      } satisfies MediaLitAsset;
    },
  };
}

const COVERED_COURSE = {
  _id: { $oid: "65a000000000000000000041" },
  courseId: "covered-course",
  domain: { $oid: DOMAIN_ID },
  title: "A covered course",
  slug: "covered-course",
  type: "course",
  creatorId: "owner-user",
  published: true,
  privacy: "public",
  groups: [],
  lessons: [],
  featuredImage: {
    mediaId: "cover-1",
    file: "https://media.example/cover-1",
    mimeType: "image/png",
    originalFileName: "cover.png",
    size: 2048,
    access: "public",
  },
};

describe.serial("school import's media check", () => {
  it("checks each file on the installation's MediaLit and keeps the group it reports", async () => {
    const { clock, db } = await setup();
    // v0 may have uploaded the logo under another group than the subdomain.
    const mediaLit = mediaLitHolding({ "logo-1": "older-group", "cover-1": "moved-school" });
    const report = await importSchoolBundle(db, {
      bundle: bundle({ courses: [COVERED_COURSE] }),
      clock,
      mode: "apply",
      oneSchool: true,
      mediaLit,
    });
    expect(report.status).toBe("imported");
    expect(mediaLit.asked.sort()).toEqual(["cover-1", "logo-1"]);
    const media = report.steps.find((step) => step.name === "media")!;
    expect(media.counts).toEqual({ checked: 2, found: 2, missing: 0 });
    expect(media.warningByCode).toBeUndefined();
    // The URL is MediaLit's, not the bundle's: the server fetches it for downloads.
    const rows = await db
      .select({
        id: schema.media.mediaLitId,
        group: schema.media.mediaLitGroup,
        url: schema.media.canonicalUrl,
      })
      .from(schema.media);
    expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "cover-1", group: "moved-school", url: "https://cdn.medialit.example/cover-1" },
      { id: "logo-1", group: "older-group", url: "https://cdn.medialit.example/logo-1" },
    ]);
  });

  it("keeps the recorded group of a file MediaLit has no group for", async () => {
    const { clock, db } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle(),
      clock,
      mode: "apply",
      oneSchool: true,
      mediaLit: mediaLitHolding({ "logo-1": null }),
    });
    expect(report.status).toBe("imported");
    const rows = await db
      .select({ group: schema.media.mediaLitGroup, url: schema.media.canonicalUrl })
      .from(schema.media);
    expect(rows).toEqual([
      { group: "moved-school", url: "https://cdn.medialit.example/logo-1" },
    ]);
  });

  it("with other schools here, takes only files of the v0 school's group or of none", async () => {
    const { clock, db } = await setup();
    const otherId = "65a0000000000000000000ff";
    const logo = (mediaId: string) => ({ mediaId, file: `https://media.example/${mediaId}`, thumbnail: `https://media.example/${mediaId}/thumb`, mimeType: "image/png", access: "public" });
    const mediaLit = mediaLitHolding({ "other-logo": "other-school", "logo-1": "moved-school", "cover-1": "other-school", "shared-1": null, "loose-1": null });
    const run = (source: Bundle) => importSchoolBundle(db, { bundle: source, clock, mode: "apply", oneSchool: false, mediaLit });
    await run(bundle({
      domains: [{ _id: { $oid: otherId }, name: "other-school", email: "someone@example.com", settings: { logo: logo("shared-1") } }],
      users: [],
    }, otherId));

    const course = (number: number, mediaId: string, access = "public") => ({
      ...COVERED_COURSE,
      _id: { $oid: `65a0000000000000000001${number}` },
      courseId: `course-${number}`,
      slug: `course-${number}`,
      featuredImage: { ...logo(mediaId), access },
    });
    const report = await run(bundle({ courses: [course(10, "cover-1"), course(11, "shared-1"), course(12, "loose-1")] }));
    expect(report.status).toBe("imported");
    expect(report.steps.find((step) => step.name === "media")?.counts).toEqual({ checked: 4, found: 2, missing: 2 });
    const [school] = await db.select({ id: schema.schools.id }).from(schema.schools).where(eq(schema.schools.subdomain, "moved-school"));
    const rows = await db
      .select({ id: schema.media.mediaLitId, group: schema.media.mediaLitGroup, url: schema.media.canonicalUrl, thumbnail: schema.media.thumbnailUrl })
      .from(schema.media)
      .where(eq(schema.media.schoolId, school!.id));
    expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "cover-1", group: null, url: "https://medialit.invalid/cover-1", thumbnail: null },
      { id: "logo-1", group: "moved-school", url: "https://cdn.medialit.example/logo-1", thumbnail: null },
      { id: "loose-1", group: "moved-school", url: "https://cdn.medialit.example/loose-1", thumbnail: null },
      { id: "shared-1", group: null, url: "https://medialit.invalid/shared-1", thumbnail: null },
    ]);
  });

  it("keeps the bundle's URL of a file MediaLit can't describe only on MediaLit's own address", async () => {
    const run = async (file: string) => {
      const { clock, db } = await setup();
      const holding = mediaLitHolding({ "logo-1": "moved-school" });
      const report = await importSchoolBundle(db, {
        bundle: bundle({
          courses: [{ ...COVERED_COURSE, featuredImage: { ...COVERED_COURSE.featuredImage, file, thumbnail: "https://elsewhere.example/thumb" } }],
        }),
        clock,
        mode: "apply",
        oneSchool: true,
        mediaLit: {
          getAsset: async (input: { schoolId: string; mediaLitId: string }) => {
            if (input.mediaLitId === "cover-1") throw new Error("medialit_invalid_size");
            return holding.getAsset(input);
          },
        },
      });
      expect(report.status).toBe("imported");
      const [cover] = await db
        .select({ url: schema.media.canonicalUrl, thumbnail: schema.media.thumbnailUrl })
        .from(schema.media)
        .where(eq(schema.media.mediaLitId, "cover-1"));
      return cover;
    };
    expect(await run("https://cdn.medialit.example/cover-1/main.png")).toEqual({
      url: "https://cdn.medialit.example/cover-1/main.png",
      thumbnail: null,
    });
    expect(await run("https://elsewhere.example/cover-1")).toEqual({
      url: "https://medialit.invalid/cover-1",
      thumbnail: null,
    });
  });

  it("warns about a few missing files and imports the rest", async () => {
    const { clock, db } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle({ courses: [COVERED_COURSE] }),
      clock,
      mode: "apply",
      oneSchool: true,
      mediaLit: mediaLitHolding({ "logo-1": "moved-school" }),
    });
    expect(report.status).toBe("imported");
    expect(report.steps.find((step) => step.name === "media")).toMatchObject({
      counts: { checked: 2, found: 1, missing: 1 },
      warningByCode: { media_missing: 1 },
    });
    expect(report.warnings.map((item) => item.code)).toEqual(["media_missing"]);
    // Nothing reads the bundle's URL for a file MediaLit doesn't have.
    const [cover] = await db
      .select({ url: schema.media.canonicalUrl })
      .from(schema.media)
      .where(eq(schema.media.mediaLitId, "cover-1"));
    expect(cover?.url).toBe("https://medialit.invalid/cover-1");
  });

  it("blocks when the files aren't there or the server can't tell", async () => {
    const { clock, db, schools } = await setup();
    const run = (mediaLit: Parameters<typeof importSchoolBundle>[1]["mediaLit"]) =>
      importSchoolBundle(db, { bundle: bundle(), clock, mode: "apply", oneSchool: true, mediaLit, sleep: async () => {} });

    const elsewhere = await run(mediaLitHolding({}));
    expect(elsewhere.status).toBe("blocked");
    expect(elsewhere.blocking.map((item) => item.code)).toEqual(["media_not_found"]);
    expect((await run(mediaLitHolding({}, 401))).blocking.map((item) => item.code)).toEqual([
      "medialit_key_rejected",
    ]);
    expect((await run(mediaLitHolding({}, 502))).blocking.map((item) => item.code)).toEqual([
      "medialit_unreachable",
    ]);
    // Still too many requests after waiting ten minutes.
    expect((await run(mediaLitHolding({}, 429))).blocking.map((item) => item.code)).toEqual([
      "medialit_rate_limited",
    ]);
    expect((await run(null)).blocking.map((item) => item.code)).toEqual([
      "medialit_not_configured",
    ]);
    expect(await schools()).toEqual([]);
  });

  it("waits when MediaLit asks it to slow down, and retries a brief failure", async () => {
    const { clock, db } = await setup();
    const waits: number[] = [];
    const run = (mediaLit: ReturnType<typeof mediaLitHolding>) =>
      importSchoolBundle(db, {
        bundle: bundle(),
        clock,
        mode: "dry_run",
        oneSchool: true,
        mediaLit,
        sleep: async (ms) => {
          waits.push(ms);
        },
      });

    // MediaLit limits requests per API key; a school with many files meets it.
    const limited = mediaLitHolding({ "logo-1": "moved-school" }, 429, 3);
    const report = await run(limited);
    expect(report.status).toBe("checked");
    expect(report.steps.find((step) => step.name === "media")?.counts).toEqual({ checked: 1, found: 1, missing: 0 });
    expect(limited.asked).toHaveLength(4);
    // As long as its Retry-After says.
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.max(...waits)).toBeGreaterThan(25_000);
    expect(Math.max(...waits)).toBeLessThanOrEqual(30_000);

    const flaky = mediaLitHolding({ "logo-1": "moved-school" }, 502, 2);
    expect((await run(flaky)).status).toBe("checked");
    expect(flaky.asked).toHaveLength(3);
  });

  it("needs no MediaLit server for a school without files", async () => {
    const { clock, db } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        domains: [{ _id: { $oid: DOMAIN_ID }, name: "moved-school", email: "owner@example.com" }],
      }),
      clock,
      mode: "dry_run",
      oneSchool: true,
      mediaLit: null,
    });
    expect(report.status).toBe("checked");
    expect(report.steps.map((step) => step.name)).not.toContain("media");
  });
});

describe.serial("school import's blog posts", () => {
  const doc = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Welcome to the " },
          { type: "text", text: "new", marks: [{ type: "bold" }] },
          { type: "text", text: " blog." },
        ],
      },
      { type: "image", attrs: { src: "https://media.example/inline.png", alt: "Inline" } },
    ],
  });
  const post = (courseId: string, fields: Record<string, unknown>) => ({
    _id: { $oid: `65a0000000000000000005${courseId.slice(-2)}` },
    courseId,
    domain: { $oid: DOMAIN_ID },
    title: `Post ${courseId}`,
    slug: "hello-world",
    type: "blog",
    creatorId: "owner-user",
    cost: 0,
    costType: "free",
    privacy: "public",
    published: true,
    tags: [],
    lessons: [],
    groups: [],
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-02-01T00:00:00.000Z",
    ...fields,
  });

  it("imports v0's blog-type courses as blog posts", async () => {
    const { clock, db } = await setup();
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        courses: [
          post("post-01", {
            description: doc,
            tags: ["news", "news", " "],
            featuredImage: {
              mediaId: "post-cover",
              file: "https://media.example/post-cover",
              mimeType: "image/png",
              originalFileName: "cover.png",
              size: 2048,
              access: "public",
            },
          }),
          // Published but unlisted, with v0's older plain-text body.
          post("post-02", { privacy: "unlisted", description: "Line one\nLine two" }),
          post("post-03", {
            slug: "draft-post",
            published: false,
            creatorId: "gone-user",
            featuredImage: { mediaId: "private-cover", mimeType: "image/png", access: "private" },
          }),
        ],
        paymentplans: [
          {
            planId: "post-plan",
            domain: { $oid: DOMAIN_ID },
            entityId: "post-01",
            entityType: "course",
            userId: "owner-user",
            name: "Free",
            type: "free",
          },
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });

    expect(report.status).toBe("imported");
    const products = report.steps.find((step) => step.name === "products")!;
    expect(products.counts).toMatchObject({ seen: 0, rejected: 0 });
    const plans = report.steps.find((step) => step.name === "payment_plans")!;
    expect(plans.counts).toMatchObject({ rejected: 0 });
    const blog = report.steps.find((step) => step.name === "blog_posts")!;
    expect(blog.counts).toMatchObject({
      seen: 3,
      imported: 3,
      rejected: 0,
      published: 1,
      drafts: 2,
      plansNotImported: 1,
    });
    expect(blog.warningByCode).toEqual({
      blog_unlisted_as_draft: 1,
      slug_changed: 1,
      featured_image_invalid: 1,
      author_not_found: 1,
    });

    const rows = new Map(
      (await db.select().from(schema.blogPosts)).map((row) => [row.publicId, row]),
    );
    const [owner] = await db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .innerJoin(schema.user, eq(schema.user.id, schema.schoolAccounts.userId))
      .where(eq(schema.user.email, "owner@example.com"));

    const published = rows.get("post-01")!;
    expect(published).toMatchObject({
      slug: "hello-world",
      title: "Post post-01",
      draftTitle: "Post post-01",
      excerpt: "Welcome to the new blog.",
      meta: { tags: ["news"] },
      authorSchoolAccountId: owner!.id,
      featuredImage: { url: "https://media.example/post-cover" },
    });
    expect(published.publishedAt?.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(published.content).toEqual(published.draftContent);
    // The editor's default profile keeps v0's inline images.
    expect(JSON.stringify(published.content)).toContain("https://media.example/inline.png");

    const unlisted = rows.get("post-02")!;
    expect(unlisted).toMatchObject({ slug: "hello-world-2", publishedAt: null, content: null });
    expect(unlisted.draftContent).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Line one" }] },
        { type: "paragraph", content: [{ type: "text", text: "Line two" }] },
      ],
    });
    expect(rows.get("post-03")).toMatchObject({
      slug: "draft-post",
      authorSchoolAccountId: null,
      draftFeaturedImage: null,
    });

    const references = await db
      .select({ type: schema.mediaReferences.resourceType, id: schema.mediaReferences.resourcePublicId })
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.resourceType, "blog_artwork"));
    expect(references).toEqual([{ type: "blog_artwork", id: "post-01" }]);
  });
});

describe.serial("school import's team", () => {
  const user = (userId: string, fields: Record<string, unknown>) => ({
    _id: { $oid: `65a0000000000000000006${userId.length.toString().padStart(2, "0")}` },
    userId,
    domain: { $oid: DOMAIN_ID },
    email: `${userId}@example.com`,
    name: userId,
    ...fields,
  });

  it("makes v0's admins members with the permissions they had", async () => {
    const { clock, db } = await setup();
    const base = bundle();
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        users: [
          ...(base.collections.get("users") ?? []),
          user("editor", {
            permissions: ["course:enroll", "media:manage", "course:manage", "course:publish"],
            createdAt: "2024-05-01T00:00:00.000Z",
          }),
          user("gone-admin", { permissions: ["site:manage"], deleted: true }),
          user("switched-off-admin", { permissions: ["site:manage"], active: false }),
          user("titled-admin", { role: "admin", permissions: ["course:enroll"] }),
        ],
        courses: [
          {
            _id: { $oid: "65a000000000000000000041" },
            courseId: "editor-course",
            domain: { $oid: DOMAIN_ID },
            title: "The editor's course",
            slug: "editors-course",
            type: "course",
            creatorId: "editor",
            published: false,
            privacy: "unlisted",
            groups: [],
            lessons: [],
            createdAt: "2025-01-01T00:00:00.000Z",
            updatedAt: "2025-01-01T00:00:00.000Z",
          },
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });

    expect(report.status).toBe("imported");
    const team = report.steps.find((step) => step.name === "team")!;
    expect(team.counts).toMatchObject({ seen: 5, owner: 1, imported: 1, rejected: 3 });
    expect(team.rejectionByCode).toEqual({ member_deactivated: 2, no_team_permissions: 1 });

    const members = await db
      .select({
        email: schema.schoolAccounts.email,
        userId: schema.schoolAccounts.userId,
        isOwner: schema.memberships.isOwner,
        permissions: schema.memberships.permissions,
        presetId: schema.memberships.presetId,
        createdAt: schema.memberships.createdAt,
      })
      .from(schema.memberships)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
      );
    expect(members.map((member) => member.email).sort()).toEqual([
      "editor@example.com",
      "owner@example.com",
    ]);
    const editor = members.find((member) => member.email === "editor@example.com")!;
    expect(editor).toMatchObject({
      isOwner: false,
      presetId: "custom",
      createdAt: new Date("2024-05-01T00:00:00.000Z"),
    });
    expect(editor.permissions).toEqual([
      "products:read",
      "products:write",
      "products:publish",
      "media:read",
      "media:write",
      "certificates:read",
      "certificates:write",
    ]);
    // Contacts all the same.
    const accounts = await db
      .select({ email: schema.schoolAccounts.email })
      .from(schema.schoolAccounts);
    expect(accounts.map((account) => account.email)).toEqual(
      expect.arrayContaining(["gone-admin@example.com", "titled-admin@example.com"]),
    );
    // What a member made names them.
    const [product] = await db.select().from(schema.products);
    expect(product?.createdBy).toBe(editor.userId);
  });
});

describe.serial("school import's enrolments", () => {
  const course = {
    _id: { $oid: "65a000000000000000000070" },
    courseId: "course-1",
    domain: { $oid: DOMAIN_ID },
    title: "Course one",
    slug: "course-one",
    type: "course",
    creatorId: "owner-user",
    published: true,
    privacy: "public",
    groups: [{ _id: "group-1", name: "Start", rank: 1, lessonsOrder: ["lesson-text", "lesson-quiz"] }],
    lessons: ["lesson-text", "lesson-quiz"],
    defaultPaymentPlan: "course-plan",
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2025-01-01T00:00:00.000Z",
  };
  const lesson = (lessonId: string, fields: Record<string, unknown>) => ({
    lessonId,
    courseId: "course-1",
    groupId: "group-1",
    domain: { $oid: DOMAIN_ID },
    title: lessonId,
    published: true,
    requiresEnrollment: true,
    ...fields,
  });
  const plan = (planId: string, fields: Record<string, unknown>) => ({
    planId,
    domain: { $oid: DOMAIN_ID },
    userId: "owner-user",
    name: planId,
    type: "free",
    archived: false,
    internal: false,
    ...fields,
  });
  const membership = (membershipId: string, fields: Record<string, unknown>) => ({
    membershipId,
    domain: { $oid: DOMAIN_ID },
    userId: "learner-user",
    status: "active",
    createdAt: "2025-03-01T00:00:00.000Z",
    updatedAt: "2025-03-01T00:00:00.000Z",
    ...fields,
  });

  it("records that a learner had finished a course before the move", async () => {
    const { clock, db } = await setup();
    const purchases = (completedLessons: string[]) => [
      { courseId: "course-1", completedLessons, updatedAt: "2025-04-01T00:00:00.000Z" },
    ];
    const completed: Record<string, string[]> = {
      "learner-user": ["lesson-1", "lesson-2"],
      "unsubscribed-user": ["lesson-1"],
    };
    const users = (bundle().collections.get("users") ?? []).map((user) => {
      const lessons = completed[(user as { userId: string }).userId];
      return lessons ? { ...(user as object), purchases: purchases(lessons) } : user;
    });
    const text = { type: "text", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] } };
    await importSchoolBundle(db, {
      bundle: bundle({
        users,
        courses: [course],
        lessons: [lesson("lesson-1", text), lesson("lesson-2", text)],
        paymentplans: [plan("course-plan", { entityId: "course-1", entityType: "course" })],
        memberships: [
          membership("enrolment-1", { entityType: "course", entityId: "course-1", paymentPlanId: "course-plan" }),
          membership("enrolment-2", { entityType: "course", entityId: "course-1", paymentPlanId: "course-plan", userId: "unsubscribed-user" }),
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });
    const [learner] = await db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.publicId, "learner-user"));
    const recorded = await db
      .select({
        actorId: schema.activities.actorId,
        entityId: schema.activities.entityId,
        createdAt: schema.activities.createdAt,
      })
      .from(schema.activities)
      .where(eq(schema.activities.type, "course_completed"));
    expect(recorded).toEqual([
      { actorId: learner!.id, entityId: "course-1", createdAt: new Date("2025-04-01T00:00:00.000Z") },
    ]);
  });

  it("moves enrolments with their progress, quiz attempts and certificates", async () => {
    const { clock, db } = await setup();
    const base = bundle();
    const users = (base.collections.get("users") ?? []).map((user) =>
      (user as { userId: string }).userId === "learner-user"
        ? {
            ...(user as object),
            // Came from a newsletter form, then enrolled: a learner after all.
            lead: "newsletter",
            purchases: [
              {
                courseId: "course-1",
                completedLessons: ["lesson-text", "lesson-gone"],
                updatedAt: "2025-04-01T00:00:00.000Z",
              },
            ],
          }
        : user,
    );
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        users,
        courses: [course],
        lessons: [
          lesson("lesson-text", { type: "text", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] } }),
          lesson("lesson-quiz", {
            type: "quiz",
            content: { questions: [{ text: "Yes?", options: [{ text: "Yes", correctAnswer: true }, { text: "No" }] }], requiresPassingGrade: true, passingGrade: 50 },
          }),
        ],
        paymentplans: [
          plan("course-plan", { entityId: "course-1", entityType: "course" }),
          plan("community-plan", { entityId: "community-1", entityType: "community", includedProducts: ["course-1"] }),
        ],
        communities: [{ communityId: "community-1", domain: { $oid: DOMAIN_ID }, name: "Club", enabled: true, defaultPaymentPlan: "community-plan" }],
        memberships: [
          membership("enrolment-1", { entityType: "course", entityId: "course-1", paymentPlanId: "course-plan", subscriptionId: "sub_123" }),
          membership("club-1", { entityType: "community", entityId: "community-1", paymentPlanId: "community-plan", userId: "unsubscribed-user" }),
          // Access the club's plan gave the second learner.
          membership("included-1", { entityType: "course", entityId: "course-1", paymentPlanId: "community-plan", userId: "unsubscribed-user", isIncludedInPlan: true }),
          // A plan-given course with no community membership behind it.
          membership("included-2", { entityType: "course", entityId: "course-1", paymentPlanId: "community-plan", userId: "owner-user", isIncludedInPlan: true }),
        ],
        lessonevaluations: [
          { _id: { $oid: "65a1b2c30000000000000001" }, domain: { $oid: DOMAIN_ID }, lessonId: "lesson-quiz", userId: "learner-user", pass: true, requiresPassingGrade: true, score: 100, passingGrade: 50 },
        ],
        certificates: [
          { _id: { $oid: "65a000000000000000000080" }, domain: { $oid: DOMAIN_ID }, certificateId: "v0-cert-1", userId: "learner-user", courseId: "course-1", createdAt: "2025-05-01T00:00:00.000Z" },
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });

    expect(report.status).toBe("imported");
    const enrolments = report.steps.find((step) => step.name === "enrolments")!;
    expect(enrolments.rejectionByCode).toEqual({});
    expect(enrolments.counts).toMatchObject({
      enrolments: 3,
      includedEnrolments: 1,
      lessonsCompleted: 1,
      quizAttempts: 1,
      certificates: 1,
    });
    expect(enrolments.warningByCode).toEqual({
      subscription_not_moved: 1,
      included_without_community: 1,
      lesson_not_found: 1,
    });
    expect(report.notImported).not.toHaveProperty("memberships");
    const [learner] = await db
      .select({ learnerRegisteredAt: schema.schoolAccounts.learnerRegisteredAt })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.publicId, "learner-user"));
    expect(learner?.learnerRegisteredAt).toBeInstanceOf(Date);

    const rows = await db
      .select({
        publicId: schema.learnerMemberships.publicId,
        status: schema.learnerMemberships.status,
        plan: schema.learnerMemberships.paymentPlanId,
        included: schema.learnerMemberships.isIncludedInPlan,
        parent: schema.learnerMemberships.parentMembershipId,
        subscriptionId: schema.learnerMemberships.subscriptionId,
        createdAt: schema.learnerMemberships.createdAt,
      })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.entityType, "product"));
    const byId = new Map(rows.map((row) => [row.publicId, row]));
    expect(byId.get("enrolment-1")).toMatchObject({
      status: "active",
      plan: "course-plan",
      included: false,
      subscriptionId: null,
      createdAt: new Date("2025-03-01T00:00:00.000Z"),
    });
    const [club] = await db
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.publicId, "club-1"));
    expect(byId.get("included-1")).toMatchObject({ status: "active", plan: "community-plan", included: true, parent: club!.id });
    // Without the community it came with, the access has ended.
    expect(byId.get("included-2")).toMatchObject({ status: "expired", included: false });

    const [enrolment] = await db
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.publicId, "enrolment-1"));
    const progress = await db
      .select({ lesson: schema.lessons.publicId, completedAt: schema.lessonProgress.completedAt })
      .from(schema.lessonProgress)
      .innerJoin(schema.lessons, eq(schema.lessons.id, schema.lessonProgress.lessonId))
      .where(eq(schema.lessonProgress.membershipId, enrolment!.id));
    expect(progress).toEqual([{ lesson: "lesson-text", completedAt: new Date("2025-04-01T00:00:00.000Z") }]);

    // The attempt counts toward the imported quiz, dated by its v0 ID.
    const [quizLesson] = await db
      .select({ content: schema.lessons.content })
      .from(schema.lessons)
      .where(eq(schema.lessons.publicId, "lesson-quiz"));
    const [attempt] = await db.select().from(schema.lessonEvaluations);
    expect(attempt).toMatchObject({
      membershipId: enrolment!.id,
      quizId: readLessonQuiz(quizLesson!.content)!.id,
      pass: true,
      score: 100,
      passingGrade: 50,
      createdAt: new Date(Number.parseInt("65a1b2c3", 16) * 1000),
    });

    // The certificate keeps v0's ID, so its link keeps working.
    const [certificate] = await db.select().from(schema.certificates);
    expect(certificate).toMatchObject({
      verificationId: "v0-cert-1",
      issuedAt: new Date("2025-05-01T00:00:00.000Z"),
      revokedAt: null,
    });
  });

  it("moves the website: pages, sales pages, theme and menus", async () => {
    const { clock, db } = await setup();
    const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const shared = { header: { widgetId: "h", name: "header" }, footer: { widgetId: "f", name: "footer" } };
    let pageCount = 0;
    const page = (pageId: string, type: string, layout: unknown[], fields: Record<string, unknown> = {}) => ({
      _id: { $oid: `65a0000000000000000009${String((pageCount += 1)).padStart(2, "0")}` },
      pageId,
      domain: { $oid: DOMAIN_ID },
      type,
      name: pageId,
      creatorId: "owner-user",
      layout: [shared.header, ...layout, shared.footer],
      deleteable: true,
      ...fields,
    });
    const [baseDomain] = bundle().collections.get("domains")!;
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        domains: [
          {
            ...(baseDomain as object),
            themeId: "my-theme",
            sharedWidgets: {
              header: {
                name: "header",
                settings: {
                  links: [
                    { id: "l1", label: "Courses", href: "/products" },
                    { id: "l2", label: "Start", href: "/join", isButton: true },
                    { id: "l3", label: "All", href: "/p/products" },
                  ],
                  showLoginControl: false,
                },
              },
              footer: {
                name: "footer",
                settings: {
                  sections: [{ id: "s1", name: "Help", links: [{ id: "f1", label: "Contact", href: "/contact" }, { id: "f2", label: "Terms", href: "/p/terms" }] }],
                  socials: { youtube: "https://youtube.example/school", twitter: "" },
                },
              },
            },
          },
        ],
        courses: [course],
        lessons: [lesson("lesson-text", { type: "text", content: doc("Hi") })],
        paymentplans: [plan("course-plan", { entityId: "course-1", entityType: "course" })],
        communities: [{ communityId: "community-1", domain: { $oid: DOMAIN_ID }, name: "Club", enabled: true }],
        userthemes: [
          {
            _id: { $oid: "65a000000000000000000a01" },
            domain: { $oid: DOMAIN_ID },
            themeId: "my-theme",
            name: "Mine",
            theme: { _id: "x", colors: { light: { primary: "#111" }, dark: { primary: "#eee" } }, typography: {}, interactives: {}, structure: {} },
          },
        ],
        pages: [
          page("homepage", "site", [
            {
              widgetId: "hero-1",
              name: "hero",
              settings: {
                title: "Welcome",
                description: doc("Learn here"),
                buttonAction: "/p/about-us",
                secondaryButtonAction: "https://moved-school.courselit.app/p/about-us#team",
                titleFontSize: 6,
                media: { mediaId: "hero-img", file: "https://media.example/hero", mimeType: "image/png", access: "public" },
              },
            },
            {
              widgetId: "faq-1",
              name: "faq",
              settings: { title: "FAQ", description: doc("Read first"), items: [{ title: "Why?", description: doc("Because") }] },
            },
            { widgetId: "old-1", name: "legacy-thing", settings: {} },
          ]),
          page("about-us", "site", [
            { widgetId: "rt-1", name: "rich-text", settings: { text: doc("About"), alignment: "left", fontSize: 3 } },
            { widgetId: "ft-1", name: "featured", settings: { title: "Our courses", products: ["course-1", "gone-course"] } },
          ]),
          // 1.0 lists products at /products, so this page moves aside.
          page("products", "site", [{ widgetId: "rt-2", name: "rich-text", settings: { text: doc("All"), alignment: "left" } }]),
          page("course-1", "product", [
            { widgetId: "b-1", name: "banner", settings: { alignment: "right", buttonCaption: "Enroll" } },
            { widgetId: "c-1", name: "content", settings: { title: "What's inside", openByDefault: true } },
          ], { entityId: "course-1" }),
          page("blog", "blog", []),
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });

    expect(report.status).toBe("imported");
    const pages = report.steps.find((step) => step.name === "pages")!;
    expect(pages.rejectionByCode).toEqual({});
    expect(pages.counts).toMatchObject({ pages: 3, salesPages: 1, standardSalesPages: 1, pagesSkipped: 1, themes: 1, blocksDropped: 1 });
    expect(pages.warningByCode).toEqual({ block_dropped: 1, page_slug_changed: 1, featured_products_adapted: 1 });
    expect(report.notImported).not.toHaveProperty("pages");

    const [theme] = await db.select().from(schema.websiteThemes);
    expect(theme).toMatchObject({ name: "Mine", style: { colors: { light: { primary: "#111" }, dark: { primary: "#eee" } } } });
    expect(theme!.style).not.toHaveProperty("_id");
    const [settings] = await db.select().from(schema.websiteSettings);
    expect(settings!.themeId).toBe(theme!.publicId);
    expect(settings!.sharedWidgets.header.settings).toMatchObject({
      links: [
        { id: "l1", label: "Courses", href: "/products" },
        { id: "l2", label: "Start", href: "/join", isButton: true },
        // v0 served site pages at /p/<id>; 1.0 serves them at /<slug>.
        { id: "l3", label: "All", href: "/products-2" },
      ],
    });
    // v0's header had no call to action: blank, so the page builder's sample doesn't fill in.
    expect(settings!.sharedWidgets.header.settings).toMatchObject({ ctaLabel: "", ctaHref: "" });
    expect(settings!.sharedWidgets.footer.settings).toMatchObject({
      columns: [{ id: "s1", title: "Help", links: [{ id: "f1", label: "Contact", href: "/contact" }, { id: "f2", label: "Terms", href: "/terms" }] }],
      socials: { youtube: "https://youtube.example/school" },
    });

    const rows = await db.select().from(schema.websitePages);
    const bySlug = new Map(rows.map((row) => [row.slug, row]));
    const home = bySlug.get("")!;
    expect(home.layout.map((widget) => widget.name)).toEqual(["header", "hero", "rich-text", "faq", "footer"]);
    expect(home.draftLayout).toEqual(home.layout);
    expect(home.publishedAt).not.toBeNull();
    // The import replaced the starter homepage, so an editor open on it is told.
    expect(home.contentVersion).toBe(2);
    const hero = home.layout[1]!.settings!;
    expect(hero).toMatchObject({ title: "Welcome", description: doc("Learn here"), buttonAction: "/about-us", secondaryButtonAction: "/about-us#team", media: { mediaId: expect.stringMatching(/^med_/), url: "https://media.example/hero" } });
    expect(hero).not.toHaveProperty("titleFontSize");
    // Buttons v0 didn't label stay unlabelled, not the page builder's sample copy.
    expect(hero).toMatchObject({ buttonCaption: "", secondaryButtonCaption: "" });
    expect(home.layout[3]!.settings).toMatchObject({ items: [{ question: "Why?", answer: "Because" }] });
    expect(bySlug.get("about-us")?.layout.map((widget) => widget.name)).toEqual(["header", "rich-text", "grid", "footer"]);
    // The products v0's featured block named, as cards linking to them.
    expect(bySlug.get("about-us")?.layout[2]?.settings).toMatchObject({
      title: "Our courses",
      items: [{ title: "Course one", buttonAction: "/p/course-one" }],
    });
    expect(bySlug.has("products-2")).toBe(true);

    const [product] = await db.select().from(schema.products);
    const sales = rows.find((row) => row.productId === product!.id)!;
    expect(sales.layout.map((widget) => widget.name)).toEqual(["header", "courselit-product", "courselit-product-curriculum", "footer"]);
    expect(sales.layout[1]!.settings).toMatchObject({ buttonCaption: "Enroll", textPosition: "right" });
    expect(sales.layout[2]!.settings).toMatchObject({ title: "What's inside", openByDefault: true });
    // The community had no v0 page: it gets 1.0's standard one.
    expect(rows.find((row) => row.communityId !== null)?.layout.map((widget) => widget.name)).toEqual(["header", "courselit-community", "footer"]);
  });

  it("moves paid invoices as payment history", async () => {
    const { clock, db } = await setup();
    const invoice = (invoiceId: string, fields: Record<string, unknown>) => ({
      invoiceId,
      domain: { $oid: DOMAIN_ID },
      membershipSessionId: "session",
      status: "paid",
      paymentProcessor: "stripe",
      currencyISOCode: "usd",
      createdAt: "2025-03-01T00:00:00.000Z",
      updatedAt: "2025-03-01T00:05:00.000Z",
      ...fields,
    });
    const report = await importSchoolBundle(db, {
      bundle: bundle({
        courses: [course],
        lessons: [lesson("lesson-text", { type: "text", content: { type: "doc", content: [] } })],
        paymentplans: [
          plan("course-plan", { entityId: "course-1", entityType: "course", type: "onetime", oneTimeAmount: 19.99 }),
          plan("community-plan", { entityId: "community-1", entityType: "community", type: "subscription", subscriptionMonthlyAmount: 5 }),
        ],
        communities: [{ communityId: "community-1", domain: { $oid: DOMAIN_ID }, name: "Club", enabled: true, defaultPaymentPlan: "community-plan" }],
        memberships: [
          membership("enrolment-1", { entityType: "course", entityId: "course-1", paymentPlanId: "course-plan" }),
          membership("club-1", { entityType: "community", entityId: "community-1", paymentPlanId: "community-plan", userId: "unsubscribed-user" }),
        ],
        invoices: [
          invoice("inv-course", { membershipId: "enrolment-1", amount: 19.99, paymentProcessorTransactionId: "pi_123" }),
          invoice("inv-club", { membershipId: "club-1", amount: 5, paymentProcessor: "razorpay", currencyISOCode: "USD" }),
          // A checkout that was started and never paid.
          invoice("inv-abandoned", { membershipId: "enrolment-1", amount: 19.99, status: "pending" }),
          invoice("inv-lemon", { membershipId: "enrolment-1", amount: 19.99, paymentProcessor: "lemonsqueezy" }),
          invoice("inv-orphan", { membershipId: "no-such-membership", amount: 1 }),
        ],
      }),
      clock,
      mode: "apply",
      oneSchool: true,
    });

    expect(report.status).toBe("imported");
    const invoices = report.steps.find((step) => step.name === "invoices")!;
    expect(invoices.counts).toMatchObject({ imported: 2, notPaid: 1, productInvoices: 1, communityInvoices: 1 });
    expect(invoices.rejectionByCode).toEqual({ provider_unsupported: 1, membership_mapping_missing: 1 });
    expect(report.notImported).not.toHaveProperty("invoices");

    const [enrolment] = await db
      .select({ id: schema.learnerMemberships.id, accountId: schema.learnerMemberships.schoolAccountId })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.publicId, "enrolment-1"));
    const [sale] = await db
      .select({
        checkout: schema.storefrontCheckoutAttempts,
        payment: schema.storefrontPayments,
        invoice: schema.storefrontInvoices,
      })
      .from(schema.storefrontInvoices)
      .innerJoin(schema.storefrontPayments, eq(schema.storefrontPayments.id, schema.storefrontInvoices.paymentId))
      .innerJoin(schema.storefrontCheckoutAttempts, eq(schema.storefrontCheckoutAttempts.id, schema.storefrontInvoices.checkoutId));
    expect(sale!.checkout).toMatchObject({
      schoolAccountId: enrolment!.accountId,
      membershipId: enrolment!.id,
      provider: "stripe",
      status: "paid",
      currency: "USD",
      amountMinor: 1999,
    });
    expect(sale!.payment).toMatchObject({
      providerPaymentId: "pi_123",
      kind: "one_time",
      status: "succeeded",
      amountMinor: 1999,
      occurredAt: new Date("2025-03-01T00:05:00.000Z"),
    });
    expect(sale!.invoice).toMatchObject({ status: "paid", amountMinor: 1999, issuedAt: new Date("2025-03-01T00:00:00.000Z") });

    const [clubPayment] = await db.select().from(schema.communityPayments);
    expect(clubPayment).toMatchObject({
      providerPaymentId: "v0-invoice:inv-club",
      kind: "subscription",
      currency: "USD",
      amountMinor: 500,
    });
    const [clubInvoice] = await db.select().from(schema.communityInvoices);
    expect(clubInvoice).toMatchObject({ paymentId: clubPayment!.id, status: "paid", amountMinor: 500 });
  });

  it("reads the school back after the import, and finds any difference", async () => {
    const { clock, db } = await setup();
    const users = (bundle().collections.get("users") as Array<Record<string, unknown>>).map((user) =>
      user.userId === "learner-user"
        ? { ...user, purchases: [{ courseId: "course-1", completedLessons: ["lesson-text", "deleted-lesson"] }] }
        : user,
    );
    const moved = bundle({
      users,
      courses: [course],
      lessons: [lesson("lesson-text", { type: "text", content: { type: "doc", content: [] } })],
      paymentplans: [plan("course-plan", { entityId: "course-1", entityType: "course", type: "onetime", oneTimeAmount: 19.99 })],
      memberships: [membership("enrolment-1", { entityType: "course", entityId: "course-1", paymentPlanId: "course-plan" })],
      invoices: [
        {
          invoiceId: "inv-course",
          domain: { $oid: DOMAIN_ID },
          membershipId: "enrolment-1",
          status: "paid",
          paymentProcessor: "stripe",
          currencyISOCode: "usd",
          amount: 19.99,
        },
      ],
    });
    const report = await importSchoolBundle(db, { bundle: moved, clock, mode: "apply", oneSchool: true });
    expect(report.status).toBe("imported");
    expect(report.verification?.passed).toBe(true);
    expect(report.verification?.money).toEqual({ USD: { expected: 1999, imported: 1999 } });
    const checked = Object.fromEntries(report.verification!.checks.map((check) => [check.name, check.checked]));
    expect(checked).toMatchObject({ learners: 3, unsubscribes: 1, courses: 1, lessons: 1, access: 1, progress: 1, money: 1 });

    const [school] = await db.select({ id: schema.schools.id }).from(schema.schools);
    const verify = () =>
      verifySchoolImport(db, { bundle: moved, schoolId: school!.id, rejectedIds: new Set(), warnings: [] });
    const failures = async () =>
      Object.fromEntries(
        (await verify()).checks
          .filter((check) => check.failed > 0)
          .map((check) => [check.name, check.failures.map((failure) => failure.code)]),
      );

    // Money: an invoice that changed on the way, and so its currency's total.
    await db.update(schema.storefrontInvoices).set({ amountMinor: 1 });
    expect(await failures()).toEqual({ money: ["invoice_differs", "total_differs"] });
    await db.update(schema.storefrontInvoices).set({ amountMinor: 1999 });

    // Money: a sale without its checkout line, so revenue leaves it out.
    const lines = await db.select().from(schema.checkoutItems);
    expect(lines).toHaveLength(1);
    await db.delete(schema.checkoutItems);
    expect(await failures()).toEqual({ money: ["sale_not_counted"] });
    await db.insert(schema.checkoutItems).values(lines);

    // Access: an active enrolment that isn't active any more.
    await db
      .update(schema.learnerMemberships)
      .set({ status: "expired" })
      .where(eq(schema.learnerMemberships.publicId, "enrolment-1"));
    expect(await failures()).toEqual({ access: ["access_lost"] });
    await db
      .update(schema.learnerMemberships)
      .set({ status: "active" })
      .where(eq(schema.learnerMemberships.publicId, "enrolment-1"));

    // Progress: a completed lesson that didn't arrive. The deleted one isn't expected.
    await db.update(schema.lessonProgress).set({ completedAt: null });
    expect(await failures()).toEqual({ progress: ["completed_lesson_missing"] });
    await db.update(schema.lessonProgress).set({ completedAt: new Date() });

    // Unsubscribes: someone who unsubscribed on v0, queued as subscribed.
    const jobs = await db.select().from(schema.integrationOutboxJobs);
    const optedOut = jobs.find((job) => (job.payload as { subscribed?: boolean }).subscribed === false)!;
    await db
      .update(schema.integrationOutboxJobs)
      .set({ payload: { ...(optedOut.payload as object), subscribed: true } })
      .where(eq(schema.integrationOutboxJobs.id, optedOut.id));
    expect(await failures()).toEqual({ unsubscribes: ["subscribed"] });
    await db
      .update(schema.integrationOutboxJobs)
      .set({ payload: optedOut.payload })
      .where(eq(schema.integrationOutboxJobs.id, optedOut.id));

    // A record that's neither moved nor rejected, and mappings that lead nowhere.
    await db.delete(schema.migrationMappings).where(eq(schema.migrationMappings.sourceId, "lesson-text"));
    const [run] = await db.select({ id: schema.migrationRuns.id }).from(schema.migrationRuns).limit(1);
    await db.insert(schema.migrationMappings).values([
      { id: crypto.randomUUID(), sourceSystem: "courselit-mongo", sourceCollection: "courses", sourceId: "ghost", targetTable: "products", targetId: crypto.randomUUID(), schoolId: school!.id, runId: run!.id, createdAt: new Date() },
      { id: crypto.randomUUID(), sourceSystem: "courselit-mongo", sourceCollection: "courses", sourceId: "odd", targetTable: "no_such_table", targetId: "x", schoolId: school!.id, runId: run!.id, createdAt: new Date() },
    ]);
    expect(await failures()).toEqual({
      mappings_resolve: ["mapping_target_missing", "unknown_target_table"],
      lessons: ["not_moved_or_rejected"],
    });
    // A rejected record is accounted for.
    const rejected = await verifySchoolImport(db, {
      bundle: moved,
      schoolId: school!.id,
      rejectedIds: new Set(["lesson-text"]),
      warnings: [],
    });
    expect(rejected.checks.find((check) => check.name === "lessons")?.failed).toBe(0);
  });
});
