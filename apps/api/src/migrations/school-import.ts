/**
 * Imports one v0 school from a migration bundle in a single pass
 * (docs/cli.md, sections 4.1 and 4.4), with the importers in this folder.
 *
 * Everything runs in one transaction. A dry run rolls it back at the end, so
 * its report is the one an apply would give: later steps see the rows the
 * earlier ones would write. An apply that's blocked rolls back too, leaving
 * the installation as it was.
 *
 * What no importer reads yet is listed in `notImported`, never dropped
 * silently; a later release can top the school up with it.
 */
import { type Clock, uuidv7 } from "@codelitdev/platform";
import type { Bundle } from "@courselit/migration-bundle";
import { eq, ne } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { importLegacyBlogPosts, isV0BlogPost } from "./blog-posts.js";
import { importLegacyCertificateTemplates } from "./certificate-templates.js";
import { importLegacyCommunities } from "./communities.js";
import { recordCheckoutTrial } from "../school-trials.js";
import { importLegacyDomains } from "./domains.js";
import { importLegacyEnrolments } from "./enrolments.js";
import { importLegacyInvoices } from "./invoices.js";
import { importLegacyPages } from "./pages.js";
import { DISCUSSION_COLLECTIONS, importLegacyProductDiscussions } from "./product-discussions.js";
import { importLegacyLearners } from "./learners.js";
import { importLegacyNotifications } from "./notifications.js";
import { upgradeV0Bundle } from "./v0-upgrade.js";
import {
  EMAIL_COLLECTIONS,
  importLegacyEmailData,
  type EmailDataWarningCode,
} from "./email-data.js";
import { importLegacyPaymentPlans } from "./payment-plans.js";
import { connectImportedPaymentWebhooks, importLegacyPaymentSettings } from "./payment-settings.js";
import type { PaymentProviderName } from "../payments.js";
import { importLegacyProducts } from "./products.js";
import { importLegacyTeam } from "./team.js";
import { checkV0MediaOnServer, type V0MediaCheck } from "./v0-media.js";
import { type Verification, verifySchoolImport } from "./verify.js";

export type SchoolImportMode = "dry_run" | "apply";

export type SchoolImportStep = {
  name: string;
  counts: Record<string, number>;
  rejectionByCode: Record<string, number>;
  /** What was imported with something left out, by code (media, for example). */
  warningByCode?: Record<string, number>;
  rejections: ReadonlyArray<{
    sourceId: string | null;
    code: string;
    details?: Record<string, unknown>;
  }>;
};

export type SchoolImportBlock = { code: string; message: string };

export type SchoolImportReport = {
  mode: SchoolImportMode;
  /** `checked`: a dry run that found nothing blocking. */
  status: "imported" | "checked" | "blocked";
  source: { domainId: string; name: string };
  /** The 1.0 school's public ID, once imported. Null in a dry run. */
  schoolPublicId: string | null;
  blocking: SchoolImportBlock[];
  warnings: SchoolImportBlock[];
  steps: SchoolImportStep[];
  /** Documents per v0 collection that no importer reads yet. */
  notImported: Record<string, number>;
  /** TXT records for custom domains v0 hadn't verified. */
  verificationChallenges: Array<{ hostname: string; name: string; value: string }>;
  /** The import read back and compared with the bundle; null when it stopped earlier. */
  verification: Verification | null;
};

type JsonRecord = Record<string, unknown>;

/** Collections the importers read. The rest is reported as not imported. */
const COMMUNITY_COLLECTIONS = {
  communities: "communities",
  posts: "communityposts",
  comments: "communitycomments",
  reactions: "communityreactions",
  subscribers: "communitypostsubscribers",
  reports: "communityreports",
} as const;

const IMPORTED_COLLECTIONS = new Set([
  "domains",
  "users",
  "courses",
  "lessons",
  "notifications",
  "notificationpreferences",
  "lessonevaluations",
  "certificates",
  "certificatetemplates",
  "invoices",
  "pages",
  "userthemes",
  ...Object.values(COMMUNITY_COLLECTIONS),
  ...Object.values(DISCUSSION_COLLECTIONS),
  ...Object.values(EMAIL_COLLECTIONS),
]);

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function idOf(value: unknown): string | null {
  const record = asRecord(value);
  if (record && typeof record.$oid === "string") return record.$oid;
  return typeof value === "string" ? value : null;
}

function entityType(document: unknown): string {
  const value = asRecord(document)?.entityType;
  return typeof value === "string" ? value.toLowerCase() : "";
}

/** v0's internal free plan, which staff memberships use. */
function isInternalPlan(plan: unknown): boolean {
  return asRecord(plan)?.internal === true;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

class Rollback extends Error {}

/** Whether any record names a school (`domain`) other than the bundle's. */
function holdsAnotherSchool(bundle: Bundle, domainId: string): boolean {
  for (const [name, documents] of bundle.collections) {
    if (name === "domains") continue;
    for (const document of documents) {
      const school = asRecord(document)?.domain;
      if (school !== undefined && school !== null && idOf(school) !== domainId) return true;
    }
  }
  return false;
}

/**
 * Imports the bundle's school. With `oneSchool` (a self-hosted installation)
 * it is blocked when the installation already has a school. Without it (the
 * hosted product) the school arrives `imported`, offline until its owner picks
 * a CourseLit plan, and the owner's free trial counts as used.
 */
export async function importSchoolBundle(
  db: AppDb,
  input: {
    bundle: Bundle;
    clock: Clock;
    mode: SchoolImportMode;
    oneSchool: boolean;
    /** The installation's `SUPER_ADMIN_EMAIL`, normalized. */
    superAdminEmail?: string | null;
    /**
     * The installation's MediaLit server, asked for each file the school
     * uses; null when none is configured. Omitted, the files aren't checked.
     */
    mediaLit?: Parameters<typeof checkV0MediaOnServer>[1]["mediaLit"] | null;
    /** Waits between MediaLit retries; tests pass one that returns at once. */
    sleep?: (ms: number) => Promise<void>;
    /** The school's 1.0 subdomain, instead of v0's name (`--subdomain`). */
    subdomain?: string | null;
    /**
     * After an apply, register 1.0's payment webhooks on the school's
     * provider accounts and replace v0's. Off, the keys still move and the
     * owner registers them by saving the payment settings.
     */
    paymentWebhooks?: boolean;
  },
): Promise<SchoolImportReport> {
  const { mode } = input;
  // A school that skipped some of 0.74's own data migrations is brought up
  // to the shapes the importers read first (v0-upgrade.ts).
  const upgrade = upgradeV0Bundle(input.bundle);
  const bundle = upgrade.bundle;
  const all = (name: string): readonly unknown[] => bundle.collections.get(name) ?? [];
  const report: SchoolImportReport = {
    mode,
    status: "blocked",
    source: { domainId: bundle.header.source.domainId, name: bundle.header.source.name },
    schoolPublicId: null,
    blocking: [],
    warnings: [],
    steps: [],
    notImported: notImported(bundle),
    verificationChallenges: [],
    verification: null,
  };
  if (Object.keys(upgrade.counts).length > 0) {
    report.steps.push(
      step("older_data", { counts: upgrade.counts, rejectionByCode: {}, rejections: [] }),
    );
  }
  const block = (code: string, message: string) => {
    report.blocking.push({ code, message });
    return report;
  };

  const domains = all("domains");
  const domain = asRecord(domains[0]);
  if (domains.length !== 1 || !domain || idOf(domain._id) !== report.source.domainId) {
    return block("bundle_school_mismatch", "The bundle must hold exactly the one school it names.");
  }
  if (holdsAnotherSchool(input.bundle, report.source.domainId)) {
    return block(
      "records_of_another_school",
      "The bundle holds records of another school. Export the school again and use the new file.",
    );
  }
  const ownerEmail = typeof domain.email === "string" ? normalizeEmail(domain.email) : "";
  if (!ownerEmail) {
    return block("owner_unknown", "The 0.74 school has no owner email, so it has no owner to move.");
  }
  if (input.superAdminEmail && input.superAdminEmail !== ownerEmail) {
    report.warnings.push({
      code: "owner_not_super_admin",
      message:
        "The 0.74 school's owner isn't this installation's admin email. The owner keeps the school; the admin can't create another one.",
    });
  }

  let webhooks: { schoolId: string; providers: PaymentProviderName[] } | null = null;
  // Each step's warnings by record, for the check after the import.
  const stepWarnings: Array<{ sourceId: string | null; code: string }> = [];
  const track = (name: string, result: Parameters<typeof step>[1]) => {
    for (const warning of result.warnings ?? []) {
      const sourceId = (warning as { sourceId?: unknown }).sourceId;
      stepWarnings.push({ code: warning.code, sourceId: typeof sourceId === "string" ? sourceId : null });
    }
    return step(name, result);
  };
  try {
    await db.transaction(async (txDb) => {
      const tx = txDb as unknown as AppDb;
      if (input.oneSchool) {
        const [existing] = await tx
          .select({ id: schema.schools.id })
          .from(schema.schools)
          .where(ne(schema.schools.status, "deleted"))
          .limit(1);
        if (existing) {
          block(
            "school_exists",
            "This installation already has a school, and it holds only one. Move the 0.74 school into a fresh installation.",
          );
          throw new Rollback();
        }
      }
      const owner = await ensureOwnerAccount(tx, input.clock, ownerEmail, all("users"));

      const schoolOptions = { clock: input.clock, mode: "apply" as const };
      const school = await importLegacyDomains(tx, {
        ...schoolOptions,
        records: domains,
        subdomain: input.subdomain,
        // A hosted school needs a CourseLit plan. Arriving `active` without
        // one, the lifecycle check would make it read-only and warn its owner
        // that it will be deleted. `imported` waits for the owner's checkout.
        status: input.oneSchool ? "active" : "imported",
      });
      report.steps.push(track("school", school));
      if (school.warnings.length > 0) {
        report.warnings.push({
          code: "custom_domain_dropped",
          message:
            "The 0.74 school's custom domain isn't a valid web address, so it was left out. The school moves on its subdomain; add the domain again in its settings.",
        });
      }
      report.verificationChallenges = school.verificationChallenges.map(
        ({ hostname, name, value }) => ({ hostname, name, value }),
      );
      if (school.counts.imported !== 1) {
        const code = school.rejections[0]?.code ?? "school_not_imported";
        const messages: Record<string, string> = {
          host_taken:
            "Another school here already uses this school's address. Give the school another one with --subdomain.",
          invalid_name:
            "The 0.74 school's name can't be its address here (3 to 63 letters, digits or dashes). Give it one with --subdomain.",
          invalid_subdomain:
            "The --subdomain given isn't a valid address: use 3 to 63 lowercase letters, digits or dashes.",
        };
        block(code, messages[code] ?? "The school itself couldn't be imported, so nothing else can be.");
        throw new Rollback();
      }
      const [mapping] = await tx
        .select({ targetId: schema.migrationMappings.targetId })
        .from(schema.migrationMappings)
        .where(eq(schema.migrationMappings.runId, school.runId))
        .limit(1);
      if (!mapping) throw new Error("imported_school_not_mapped");
      // From here on, every record is matched within this school.
      const options = { ...schoolOptions, schoolId: mapping.targetId };
      // The owner already is a customer, so their first checkout here starts
      // the plan in full, without the free trial and its limits.
      if (!input.oneSchool) {
        await recordCheckoutTrial(tx, { schoolId: mapping.targetId, endsAt: null }, input.clock);
      }
      const [imported] = await tx
        .select({ publicId: schema.schools.publicId })
        .from(schema.schools)
        .where(eq(schema.schools.id, mapping.targetId))
        .limit(1);
      report.schoolPublicId = imported?.publicId ?? null;
      if (mapping) {
        const payments = await importLegacyPaymentSettings(tx, {
          schoolId: mapping.targetId,
          domain,
        });
        report.steps.push(track("payments", payments));
        report.warnings.push(...payments.warnings);
        webhooks = { schoolId: mapping.targetId, providers: payments.webhookProviders };
      }
      // v0 content names its author by v0 user ID. Map the owner's to their
      // account here, so courses and communities they made find them.
      if (owner.v0UserId && mapping) {
        await tx.insert(schema.migrationMappings).values({
          id: uuidv7(input.clock),
          sourceSystem: school.sourceSystem,
          sourceCollection: "users",
          sourceId: owner.v0UserId,
          targetTable: "user",
          targetId: owner.userId,
          schoolId: mapping.targetId,
          runId: school.runId,
          createdAt: input.clock.now(),
        });
      }

      report.steps.push(
        track("learners", await importLegacyLearners(tx, { ...options, records: all("users") })),
      );
      report.steps.push(
        track("team", await importLegacyTeam(tx, { ...options, records: all("users") })),
      );
      // v0 keeps blog posts as courses of type `blog`.
      const courses = all("courses");
      const postIds = new Set(
        courses.filter(isV0BlogPost).map((post) => asRecord(post)?.courseId),
      );
      // v0's internal free plan only put staff and hand-added learners on a
      // course; 1.0 gives that access without a plan, so it has nothing to move.
      const coursePlans = all("paymentplans").filter(
        (plan) => entityType(plan) === "course" && !isInternalPlan(plan),
      );
      const isPostPlan = (plan: unknown) => postIds.has(asRecord(plan)?.entityId);
      report.steps.push(
        track(
          "products",
          await importLegacyProducts(tx, {
            ...options,
            courses: courses.filter((course) => !isV0BlogPost(course)),
            lessons: all("lessons"),
          }),
        ),
      );
      report.steps.push(
        track(
          "blog_posts",
          await importLegacyBlogPosts(tx, {
            ...options,
            courses,
            plans: coursePlans.filter(isPostPlan),
          }),
        ),
      );
      report.steps.push(
        track(
          "payment_plans",
          await importLegacyPaymentPlans(tx, {
            ...options,
            plans: coursePlans.filter((plan) => !isPostPlan(plan)),
            courses,
          }),
        ),
      );
      // Before enrolments: the certificates they issue use these templates.
      if (mapping) {
        report.steps.push(
          track(
            "certificate_templates",
            await importLegacyCertificateTemplates(tx, {
              ...options,
              schoolId: mapping.targetId,
              group: typeof domain.name === "string" ? domain.name : "",
              templates: all("certificatetemplates"),
            }),
          ),
        );
      }
      const communities = await importLegacyCommunities(tx, {
        ...options,
        exportData: {
          communities: all(COMMUNITY_COLLECTIONS.communities),
          plans: all("paymentplans").filter(
            (plan) => entityType(plan) === "community" || isInternalPlan(plan),
          ),
          memberships: all("memberships").filter(
            (membership) => entityType(membership) === "community",
          ),
          posts: all(COMMUNITY_COLLECTIONS.posts),
          comments: all(COMMUNITY_COLLECTIONS.comments),
          reactions: all(COMMUNITY_COLLECTIONS.reactions),
          subscribers: all(COMMUNITY_COLLECTIONS.subscribers),
          reports: all(COMMUNITY_COLLECTIONS.reports),
        },
      });
      report.steps.push(track("communities", communities));
      if (communities.counts.communitiesMerged > 0) {
        const locked = communities.counts.spacesLocked;
        const closed = communities.counts.spacesClosed;
        report.warnings.push({
          code: "communities_merged",
          message: `This version has one community per school, so the school's ${communities.counts.communitiesMerged + 1} communities became one, with a space for each. Members of several are one member.${
            locked > 0
              ? ` ${locked === 1 ? "A community" : `${locked} communities`} that charged or approved its members ${locked === 1 ? "keeps its space" : "keep their spaces"} for the members of ${locked === 1 ? "its" : "their"} plans.`
              : ""
          }${
            closed > 0
              ? ` ${closed === 1 ? "The space of a community" : `The spaces of ${closed} communities`} that was off, or had no plan to join by, ${closed === 1 ? "is" : "are"} open to the school's staff only; open ${closed === 1 ? "it" : "them"} to members in the space's settings.`
              : ""
          }${
            communities.counts.mergedPlansOnSale > 0
              ? " The other communities' plans are still on sale too, except free ones that needed approval."
              : " Only the first community's plans are offered."
          }`,
        });
      }
      const reduced = communities.warnings.filter(({ code }) => code === "moderator_role_reduced").length;
      if (reduced > 0) {
        report.warnings.push({
          code: "moderator_role_reduced",
          message: `${reduced} ${reduced === 1 ? "person who moderated one of the joined communities posts" : "people who moderated one of the joined communities post"} in the community, but ${reduced === 1 ? "doesn't" : "don't"} moderate it: a moderator here moderates every space. Make them moderators from the community's members.`,
        });
      }
      const accessLost = communities.warnings.filter(({ code }) => code === "space_access_lost").length;
      if (accessLost > 0) {
        report.warnings.push({
          code: "space_access_lost",
          message: `${accessLost} community ${accessLost === 1 ? "membership doesn't" : "memberships don't"} open a space ${accessLost === 1 ? "its member" : "their members"} had: a member holds one plan, or ${accessLost === 1 ? "it" : "they"} had none. Give them access from the community's members.`,
        });
      }
      // After communities: a course's discussion is a space of the school's
      // community, and a school without one gets it, as a new school would.
      if (mapping) {
        report.steps.push(
          track(
            "product_discussions",
            await importLegacyProductDiscussions(tx, {
              ...options,
              schoolId: mapping.targetId,
              data: {
                comments: all(DISCUSSION_COLLECTIONS.comments),
                replies: all(DISCUSSION_COLLECTIONS.replies),
                likes: all(DISCUSSION_COLLECTIONS.likes),
                subscribers: all(DISCUSSION_COLLECTIONS.subscribers),
                reports: all(DISCUSSION_COLLECTIONS.reports),
                lessons: all("lessons"),
              },
            }),
          ),
        );
      }
      // Enrolments come after communities: access a community plan gave
      // belongs to the learner's community membership.
      report.steps.push(
        track(
          "enrolments",
          await importLegacyEnrolments(tx, {
            ...options,
            memberships: all("memberships").filter(
              (membership) => entityType(membership) === "course",
            ),
            users: all("users"),
            evaluations: all("lessonevaluations"),
            certificates: all("certificates"),
          }),
        ),
      );
      // Invoices last among sales: they belong to the memberships above.
      report.steps.push(
        track("invoices", await importLegacyInvoices(tx, { ...options, invoices: all("invoices") })),
      );
      // Pages last among content: sales pages are for the products and
      // communities above.
      if (mapping) {
        report.steps.push(
          track(
            "pages",
            await importLegacyPages(tx, {
              ...options,
              schoolId: mapping.targetId,
              group: typeof domain.name === "string" ? domain.name : "",
              createdBy: owner.userId,
              domain,
              pages: all("pages"),
              themes: all("userthemes"),
            }),
          ),
        );
      }
      report.steps.push(
        track(
          "notifications",
          await importLegacyNotifications(tx, {
            ...options,
            exportData: {
              notifications: all("notifications"),
              preferences: all("notificationpreferences"),
            },
          }),
        ),
      );
      // Last: segments and sequences refer to the products, community and
      // people above.
      if (mapping) {
        const email = await importLegacyEmailData(tx, {
          ...options,
          schoolId: mapping.targetId,
          data: {
            templates: all(EMAIL_COLLECTIONS.templates),
            segments: all(EMAIL_COLLECTIONS.segments),
            sequences: all(EMAIL_COLLECTIONS.sequences),
            users: all("users"),
          },
        });
        report.steps.push(track("email_data", email));
        reportEmailWarnings(report, email.warnings);
      }

      if (mapping) {
        const rejectedIds = new Set<string>();
        for (const item of report.steps) {
          for (const rejection of item.rejections) {
            // A repeated ID's first record must itself be there or rejected.
            if (rejection.sourceId && rejection.code !== "duplicate_source_id")
              rejectedIds.add(rejection.sourceId);
          }
        }
        report.verification = await verifySchoolImport(tx, {
          bundle,
          schoolId: mapping.targetId,
          rejectedIds,
          warnings: stepWarnings,
        });
        if (!report.verification.passed) {
          const failed = report.verification.checks.filter((check) => check.failed > 0);
          block(
            "verification_failed",
            `Reading the school back after the import found differences from CourseLit 0.74 (${failed
              .map((check) => `${check.name}: ${check.failed}`)
              .join(", ")}), so nothing was imported. The full report lists them; please report it as a bug.`,
          );
          throw new Rollback();
        }
      }

      if (input.mediaLit !== undefined && mapping) {
        const blocked = await checkMedia(tx, report, {
          schoolId: mapping.targetId,
          mediaLit: input.mediaLit,
          v0Group: input.oneSchool ? null : typeof domain.name === "string" ? domain.name : "",
          clock: input.clock,
          sleep: input.sleep,
        });
        if (blocked) throw new Rollback();
      }

      report.status = mode === "apply" ? "imported" : "checked";
      if (mode === "dry_run") throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  if (mode === "dry_run") report.schoolPublicId = null;
  // Assigned in the transaction's callback, which narrowing doesn't see.
  const job = webhooks as { schoolId: string; providers: PaymentProviderName[] } | null;
  if (report.status === "imported" && job && report.schoolPublicId) {
    await connectWebhooks(db, report, {
      ...job,
      schoolPublicId: report.schoolPublicId,
      domain,
      enabled: input.paymentWebhooks === true,
    });
  }
  return report;
}

/** Registers 1.0's payment webhooks once the school is committed. */
async function connectWebhooks(
  db: AppDb,
  report: SchoolImportReport,
  input: {
    schoolId: string;
    schoolPublicId: string;
    providers: PaymentProviderName[];
    domain: JsonRecord;
    enabled: boolean;
  },
) {
  if (input.providers.length === 0) return;
  if (!input.enabled) {
    report.warnings.push({
      code: "payment_webhooks_skipped",
      message:
        "The school's payment keys moved, but no webhook was registered with them, so payments aren't recorded yet. Save the payment settings in the admin to register it.",
    });
    return;
  }
  const result = await connectImportedPaymentWebhooks(db, input);
  const payments = report.steps.find((item) => item.name === "payments");
  if (payments) Object.assign(payments.counts, result.counts);
  report.warnings.push(...result.warnings);
}

const MEDIA_FAILURES: Record<NonNullable<V0MediaCheck["failure"]>, string> = {
  medialit_unreachable:
    "This installation's MediaLit server couldn't be reached, so the school's files couldn't be checked.",
  medialit_key_rejected:
    "This installation's MediaLit server refused its API key, so the school's files couldn't be checked.",
  medialit_rate_limited:
    "This installation's MediaLit server kept saying it had too many requests for 10 minutes, so the school's files couldn't all be checked. Run migrate again later.",
};

const SAME_MEDIALIT =
  "Install with the MediaLit server and API key the 0.74 school used, so its files stay where they are.";

/**
 * Checks that the files the school uses are on the installation's MediaLit
 * server. Blocks when it can't tell, or when none are there (another server
 * or key); a few missing files are only a warning. True when blocked.
 */
async function checkMedia(
  db: AppDb,
  report: SchoolImportReport,
  input: {
    schoolId: string;
    mediaLit: Parameters<typeof checkV0MediaOnServer>[1]["mediaLit"] | null;
    /** See `checkV0MediaOnServer`. */
    v0Group: string | null;
    clock: Clock;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<boolean> {
  if (!input.mediaLit) {
    const [media] = await db
      .select({ id: schema.media.id })
      .from(schema.media)
      .where(eq(schema.media.schoolId, input.schoolId))
      .limit(1);
    if (!media) return false;
    report.blocking.push({
      code: "medialit_not_configured",
      message: `This installation has no MediaLit server, and the school has files. ${SAME_MEDIALIT}`,
    });
    return true;
  }
  const check = await checkV0MediaOnServer(db, {
    schoolId: input.schoolId,
    mediaLit: input.mediaLit,
    v0Group: input.v0Group,
    clock: input.clock,
    sleep: input.sleep,
  });
  const { checked, found, missing } = check.counts;
  report.steps.push({
    name: "media",
    counts: { ...check.counts },
    rejectionByCode: {},
    ...(missing > 0 ? { warningByCode: { media_missing: missing } } : {}),
    rejections: [],
  });
  if (check.failure) {
    report.blocking.push({ code: check.failure, message: MEDIA_FAILURES[check.failure] });
    return true;
  }
  if (checked > 0 && found === 0) {
    report.blocking.push({
      code: "media_not_found",
      message: `None of the school's ${checked} files are on this installation's MediaLit server. ${SAME_MEDIALIT}`,
    });
    return true;
  }
  if (missing > 0) {
    report.warnings.push({
      code: "media_missing",
      message: `${missing} of the school's ${checked} files aren't on this installation's MediaLit server, or aren't this school's there. They show as missing where they're used.`,
    });
  }
  return false;
}

const EMAIL_WARNINGS: Partial<Record<EmailDataWarningCode, (count: number) => string>> = {
  sequence_not_started: (count) =>
    `${count} of the school's sequences or broadcasts were live on CourseLit 0.74. They moved as drafts: add the school's mailing address in its email settings, check them and start them.`,
  broadcast_sent_kept_as_draft: (count) =>
    `${count} broadcasts CourseLit 0.74 had already sent moved as drafts with their subject unchanged. Nothing sends them again unless you do.`,
  trigger_not_moved: (count) =>
    `${count} sequences start on something that didn't move, such as a product that wasn't imported. They moved as drafts that start on a new subscriber; set their trigger before starting them.`,
  filter_condition_dropped: (count) =>
    `${count} segments, sequences or broadcasts had audience conditions CourseLit can't express any more, which were left out. Check their audience before sending.`,
};

/** One report warning per kind of adapted email data. */
function reportEmailWarnings(
  report: SchoolImportReport,
  warnings: ReadonlyArray<{ code: EmailDataWarningCode }>,
) {
  const counts = new Map<EmailDataWarningCode, number>();
  for (const { code } of warnings) counts.set(code, (counts.get(code) ?? 0) + 1);
  for (const [code, count] of counts) {
    const message = EMAIL_WARNINGS[code];
    if (message) report.warnings.push({ code, message: message(count) });
  }
}

function step(
  name: string,
  result: {
    counts: object;
    rejectionByCode: Record<string, number>;
    rejections: SchoolImportStep["rejections"];
    warnings?: ReadonlyArray<{ code: string }>;
  },
): SchoolImportStep {
  const warningByCode: Record<string, number> = {};
  for (const { code } of result.warnings ?? []) {
    warningByCode[code] = (warningByCode[code] ?? 0) + 1;
  }
  return {
    name,
    counts: { ...(result.counts as Record<string, number>) },
    rejectionByCode: result.rejectionByCode,
    ...(result.warnings?.length ? { warningByCode } : {}),
    rejections: result.rejections,
  };
}

/** Bundle documents no importer reads: whole collections, and the parts of
 * shared ones that aren't a community's (product memberships and plans). */
function notImported(bundle: Bundle): Record<string, number> {
  const left: Record<string, number> = {};
  for (const [name, documents] of bundle.collections) {
    if (IMPORTED_COLLECTIONS.has(name)) continue;
    const count =
      name === "paymentplans"
        ? documents.filter(
            (plan) => !["course", "community"].includes(entityType(plan)) && !isInternalPlan(plan),
          ).length
        : name === "memberships"
          ? documents.filter(
              (membership) => !["community", "course"].includes(entityType(membership)),
            ).length
          : documents.length;
    if (count > 0) left[name] = count;
  }
  return left;
}

/**
 * The school importer needs its owner's account. A fresh installation has
 * none unless the owner signed in already, so it's made from v0's user.
 */
async function ensureOwnerAccount(
  db: AppDb,
  clock: Clock,
  email: string,
  users: readonly unknown[],
): Promise<{ userId: string; v0UserId: string | null }> {
  const v0User = users
    .map(asRecord)
    .find((user) => typeof user?.email === "string" && normalizeEmail(user.email) === email);
  const v0UserId = v0User
    ? typeof v0User.userId === "string" && v0User.userId
      ? v0User.userId
      : idOf(v0User._id)
    : null;
  const [existing] = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1);
  if (existing) return { userId: existing.id, v0UserId };
  const name =
    typeof v0User?.name === "string" && v0User.name.trim()
      ? v0User.name.trim()
      : email.split("@")[0]!;
  const now = clock.now();
  const userId = uuidv7(clock);
  await db.insert(schema.user).values({
    id: userId,
    name,
    email,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  return { userId, v0UserId };
}
