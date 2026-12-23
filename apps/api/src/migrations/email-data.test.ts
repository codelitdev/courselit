import { describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { processNextIntegrationJob, type SendLitOperations } from "../integration-provisioning.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { SendLitApiError } from "../sendlit-client.js";
import { encryptIntegrationSecret } from "../utils/integration-secrets.js";
import { EMAIL_IMPORT_JOB, toSendLitEmailContent, type EmailImportPayload } from "./email-data.js";
import { importSchoolBundle } from "./school-import.js";

const DOMAIN_ID = "65a000000000000000000001";
const domain = { $oid: DOMAIN_ID };
const oid = (n: number) => ({ $oid: `65a0000000000000000${String(n).padStart(5, "0")}` });

const v0Style = {
  colors: { background: "#ffffff", foreground: "#000000", border: "#eeeeee", accent: "#ff0000", accentForeground: "#ffffff" },
  typography: { header: { fontFamily: "Arial" }, text: { fontFamily: "Arial" }, link: { fontFamily: "Arial" } },
  structure: {
    page: { background: "#ffffff", foreground: "#000000", width: "600px", marginY: "20px", borderWidth: "1px", borderStyle: "solid", borderRadius: "4px" },
    section: { padding: { x: "24px", y: "16px" } },
  },
};

/** A v0 email: a body, and v0's own footer with the address and unsubscribe link. */
function v0Email(body: string) {
  return {
    style: v0Style,
    meta: { previewText: "Preview" },
    content: [
      { blockType: "text", settings: { content: `Hi {{subscriber.name}}, ${body}` } },
      { blockType: "image", settings: { src: "" } },
      {
        blockType: "text",
        settings: {
          content: "Thanks for reading\n{{address}}\n[Unsubscribe]({{unsubscribe_link}})",
          alignment: "right",
          fontSize: "11px",
          foregroundColor: "not-a-color",
        },
      },
    ],
  };
}

describe("toSendLitEmailContent", () => {
  it("gives way to the managed footer, keeps v0's other lines and fills in missing styles", () => {
    const converted = toSendLitEmailContent(v0Email("welcome"))!;
    expect(converted.droppedBlocks).toBe(1);
    expect(converted.footerReplaced).toBe(true);
    const blocks = converted.content.content;
    expect(blocks.map((block) => block.blockType)).toEqual(["text", "text", "footer"]);
    expect(blocks[1]!.settings.content).toBe("Thanks for reading");
    expect(blocks[2]!.settings).toMatchObject({ alignment: "right", fontSize: "11px", foregroundColor: "#64748b" });
    expect(converted.content.meta).toEqual({ previewText: "Preview" });
    expect(converted.content.style).toMatchObject({
      colors: v0Style.colors,
      interactives: { button: { padding: { x: "20px", y: "10px" } } },
      structure: v0Style.structure,
    });
  });

  it("adds the footer to an email without one, and refuses what isn't an email", () => {
    const converted = toSendLitEmailContent({ style: {}, meta: {}, content: [{ blockType: "text", settings: { content: "Hi" } }] }, "From the email")!;
    expect(converted.footerReplaced).toBe(false);
    expect(converted.content.content.map((block) => block.blockType)).toEqual(["text", "footer"]);
    expect(converted.content.meta).toEqual({ previewText: "From the email" });
    expect(toSendLitEmailContent("not an email")).toBeNull();
  });
});

function bundle(): Bundle {
  const sequence = (n: number, fields: Record<string, unknown>) => ({
    _id: oid(n),
    domain,
    sequenceId: `seq-${n}`,
    creatorId: "owner-user",
    filter: { aggregator: "or", filters: [] },
    report: {},
    ...fields,
  });
  const collections: Record<string, unknown[]> = {
    domains: [{ _id: domain, name: "email-school", email: "owner@example.com", settings: { title: "Email school" } }],
    users: [
      { _id: oid(10), userId: "owner-user", domain, email: "owner@example.com", name: "Owner", permissions: ["course:manage"] },
      { _id: oid(11), userId: "learner-user", domain, email: "learner@example.com", name: "Learner", tags: ["vip", " vip ", "early"], subscribedToUpdates: true },
    ],
    courses: [
      { _id: oid(40), courseId: "course-1", domain, title: "Course", slug: "course", type: "course", creatorId: "owner-user", published: true, privacy: "public", groups: [], lessons: [] },
    ],
    emailtemplates: [{ _id: oid(100), domain, templateId: "tpl-1", title: "Newsletter", creatorId: "owner-user", content: v0Email("news") }],
    usersegments: [
      {
        _id: oid(110),
        domain,
        segmentId: "seg-1",
        name: "Buyers",
        userId: "owner-user",
        filter: {
          filters: [
            { name: "product", condition: "Has", value: "course-1", valueLabel: "Course" },
            { name: "permission", condition: "Has", value: "course:manage" },
            { name: "product", condition: "Has", value: "deleted-course" },
          ],
        },
      },
    ],
    sequences: [
      sequence(120, {
        type: "broadcast",
        title: "Launch",
        status: "active",
        report: { broadcast: { sentAt: { $date: "2026-11-03T10:00:00.000Z" } } },
        trigger: { type: "date:occurred" },
        emails: [{ emailId: "b1", subject: "We launched", content: v0Email("launch"), delayInMillis: 0, published: true }],
        emailsOrder: ["b1"],
      }),
      sequence(121, {
        type: "broadcast",
        title: "Draft idea",
        status: "draft",
        emails: [{ emailId: "b2", subject: "", content: v0Email("idea"), delayInMillis: 0, published: false }],
      }),
      sequence(122, {
        type: "sequence",
        title: "Onboarding",
        status: "active",
        trigger: { type: "product:purchased", data: "course-1" },
        filter: { aggregator: "and", filters: [{ name: "tag", condition: "Has", value: "vip" }] },
        emails: [
          { emailId: "s2", subject: "Second", content: v0Email("two"), delayInMillis: { $numberLong: "86400000" }, published: true, action: { type: "tag:add", data: { tag: "onboarded" } } },
          { emailId: "s1", subject: "First", content: v0Email("one"), delayInMillis: 0, published: true },
        ],
        emailsOrder: ["s1", "s2"],
      }),
      sequence(123, {
        type: "sequence",
        title: "Old product",
        status: "paused",
        trigger: { type: "product:purchased", data: "deleted-course" },
        emails: [{ emailId: "o1", subject: "Hi", content: v0Email("old"), delayInMillis: 0, published: false }],
      }),
    ],
    rules: [{ _id: oid(130), domain, ruleId: "rule-1", event: "product:purchased", sequenceId: "seq-122", eventData: "course-1" }],
  };
  return {
    header: { format: "courselit-v0-bundle", version: 1, createdAt: "2026-12-20T00:00:00.000Z", writtenBy: "test", source: { domainId: DOMAIN_ID, name: "email-school" } },
    collections: new Map(Object.entries(collections)),
    summary: {},
  } as Bundle;
}

/** A SendLit that records what it was asked to create. */
function fakeSendLit() {
  const calls: Array<[string, ...unknown[]]> = [];
  let next = 0;
  const id = (prefix: string) => `${prefix}_${++next}`;
  const failures = new Map<string, Error>();
  const fail = (name: string) => {
    const error = failures.get(name);
    if (error) {
      failures.delete(name);
      throw error;
    }
  };
  const emailImport: NonNullable<SendLitOperations["emailImport"]> = {
    createTemplate: async (_key, input) => {
      calls.push(["createTemplate", input]);
      fail("createTemplate");
      return { templateId: id("tpl") } as never;
    },
    createSegment: async (_key, input) => {
      calls.push(["createSegment", input]);
      return { segmentId: id("seg") } as never;
    },
    createSequence: async (_key, input) => {
      calls.push(["createSequence", input]);
      const emailId = id("email");
      return { sequenceId: id("seq"), emails: [{ emailId }], emailsOrder: [emailId] } as never;
    },
    addSequenceEmail: async (_key, sequenceId, input) => {
      calls.push(["addSequenceEmail", sequenceId, input]);
      return { emailId: id("email") } as never;
    },
    updateSequenceEmail: async (_key, sequenceId, emailId, input) => {
      calls.push(["updateSequenceEmail", sequenceId, emailId, input]);
      return { emailId } as never;
    },
    updateSequence: async (_key, sequenceId, input) => {
      calls.push(["updateSequence", sequenceId, input]);
      fail("updateSequence");
      return { sequenceId } as never;
    },
    addContactTag: async (_key, contactId, tag) => {
      calls.push(["addContactTag", contactId, tag]);
      return { contactId } as never;
    },
  };
  return { calls, failures, ops: { emailImport } as SendLitOperations };
}

describe.serial("moving a v0 school's email data", () => {
  it("plans every template, segment, sequence and tag, then creates them as drafts in SendLit", async () => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY ??= "test-secret-that-is-at-least-thirty-two-characters";
    const clock = freezeRuntimeClock(new Date("2026-12-20T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const db = runtime.db;
    try {
      const report = await importSchoolBundle(db, { bundle: bundle(), clock, mode: "apply", oneSchool: true });
      expect(report.status).toBe("imported");
      for (const name of ["emailtemplates", "usersegments", "sequences", "rules"]) {
        expect(report.notImported[name]).toBeUndefined();
      }
      const step = report.steps.find((item) => item.name === "email_data")!;
      expect(step.counts).toMatchObject({
        seen: 6,
        ready: 6,
        rejected: 0,
        templates: 1,
        segments: 1,
        broadcasts: 2,
        sequences: 2,
        emails: 5,
        taggedContacts: 1,
        tags: 2,
        footersReplaced: 6,
      });
      expect(step.warningByCode).toEqual({
        email_block_dropped: 6,
        broadcast_sent_kept_as_draft: 1,
        sequence_not_started: 1,
        trigger_not_moved: 1,
        filter_condition_dropped: 1,
      });
      const codes = report.warnings.map((item) => item.code);
      for (const code of ["broadcast_sent_kept_as_draft", "sequence_not_started", "trigger_not_moved", "filter_condition_dropped"]) {
        expect(codes).toContain(code);
      }

      const [school] = await db.select({ id: schema.schools.id }).from(schema.schools);
      const [job] = await db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      const { plan } = job!.payload as unknown as EmailImportPayload;
      expect(plan.sequences.map((item) => item.title)).toEqual([
        "We launched",
        "Draft idea",
        "Onboarding",
        "Old product",
      ]);
      const onboarding = plan.sequences[2]!;
      expect(onboarding.emails.map((email) => email.subject)).toEqual(["First", "Second"]);
      expect(onboarding.emails[1]).toMatchObject({ delayInMillis: 86400000, action: { actionType: "tag:add", actionData: { tag: "onboarded" } } });
      expect(onboarding.trigger).toEqual({
        triggerType: "event:custom",
        triggerData: "product purchased",
        triggerFilter: { aggregator: "and", filters: [{ key: "productId", condition: "is", value: "course-1" }] },
      });
      expect(onboarding.filter).toEqual({ aggregator: "and", filters: [{ name: "tag", condition: "is", value: "vip" }] });
      expect(plan.sequences[3]!.trigger).toBeNull();
      expect(plan.segments[0]!.filter).toEqual({
        aggregator: "or",
        filters: [
          { name: "customField", key: "courselit.productIds", condition: "has", value: "course-1", valueLabel: "Course" },
          { name: "customField", key: "courselit.permissions", condition: "has", value: "products:write" },
        ],
      });
      expect(plan.tags).toHaveLength(1);
      expect(plan.tags[0]!.tags.sort()).toEqual(["early", "vip"]);

      // The team is ready and the contacts synced; only this job is left.
      await db
        .update(schema.schoolIntegrations)
        .set({ status: "ready", remoteTeamId: "team", encryptedTeamKey: encryptIntegrationSecret("sl_team_key") })
        .where(and(eq(schema.schoolIntegrations.schoolId, school!.id), eq(schema.schoolIntegrations.provider, "sendlit")));
      await db
        .update(schema.schoolAccounts)
        .set({ sendlitContactId: "contact_learner", contactActivatedAt: clock.now() })
        .where(eq(schema.schoolAccounts.id, plan.tags[0]!.schoolAccountId));
      const sendLit = fakeSendLit();
      const config = { server: "http://sendlit.test", provisioningApiKey: "key" };
      const run = () => processNextIntegrationJob(db, clock, runtime.logger, sendLit.ops, config);

      // While contacts sync, the job waits.
      await db
        .delete(schema.integrationOutboxJobs)
        .where(and(eq(schema.integrationOutboxJobs.schoolId, school!.id), eq(schema.integrationOutboxJobs.type, "provision_sendlit")));
      const syncing = await db
        .update(schema.integrationOutboxJobs)
        .set({ status: "processing" })
        .where(eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"))
        .returning({ id: schema.integrationOutboxJobs.id });
      expect(syncing.length).toBeGreaterThan(0);
      expect(await run()).toBe(true);
      const [waiting] = await db.select().from(schema.integrationOutboxJobs).where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      expect(waiting!.status).toBe("pending");
      expect(waiting!.lastError).toContain("contacts");
      await db
        .delete(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"));
      expect(sendLit.calls.filter(([name]) => name.startsWith("create"))).toEqual([]);

      // SendLit refuses the template and is down for one sequence update.
      sendLit.failures.set("createTemplate", new SendLitApiError("bad", 400, false, "invalid_email_content"));
      sendLit.failures.set("updateSequence", new SendLitApiError("down", 503, true));
      await db.update(schema.integrationOutboxJobs).set({ nextAttemptAt: clock.now() }).where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      expect(await run()).toBe(true);
      const [retrying] = await db.select().from(schema.integrationOutboxJobs).where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      expect(retrying!.status).toBe("pending");
      await db.update(schema.integrationOutboxJobs).set({ nextAttemptAt: clock.now() }).where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      expect(await run()).toBe(true);
      const [done] = await db.select().from(schema.integrationOutboxJobs).where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      expect(done!.status).toBe("done");

      const names = sendLit.calls.map(([name]) => name);
      // The retry created nothing twice, and the refused template wasn't tried again.
      expect(names.filter((name) => name === "createTemplate")).toHaveLength(1);
      expect(names.filter((name) => name === "createSegment")).toHaveLength(1);
      expect(names.filter((name) => name === "createSequence")).toHaveLength(4);
      // Each sequence's first email comes with it; Onboarding adds its second.
      expect(names.filter((name) => name === "addSequenceEmail")).toHaveLength(1);
      expect(sendLit.calls.filter(([name]) => name === "addContactTag").map((call) => call[2]).sort()).toEqual(["early", "vip"]);
      const created = sendLit.calls.filter(([name]) => name === "createSequence").map((call) => call[1]);
      expect(created[0]).toEqual({ type: "broadcast", templateId: "system:blank", title: "We launched" });
      const broadcastEmail = sendLit.calls.find(([name]) => name === "updateSequenceEmail")![3] as Record<string, unknown>;
      expect(broadcastEmail).not.toHaveProperty("published");
      expect(broadcastEmail).not.toHaveProperty("subject");

      const rejections = await db.select().from(schema.migrationRejections).where(eq(schema.migrationRejections.code, "sendlit_refused"));
      expect(rejections.map((row) => [row.sourceCollection, row.details])).toEqual([
        ["emailtemplates", { status: 400, error: "invalid_email_content" }],
      ]);
      const [run1] = await db.select().from(schema.migrationRuns).where(eq(schema.migrationRuns.scope, "email_data"));
      expect(run1!.status).toBe("succeeded");
      expect(run1!.counts).toMatchObject({
        sendlitTemplates: 0,
        sendlitSegments: 1,
        sendlitSequences: 4,
        sendlitEmails: 5,
        sendlitTaggedContacts: 1,
        sendlitRefused: 1,
      });
    } finally {
      await runtime.close();
    }
  });

  it("points community triggers at the school's live community, not a deleted one", async () => {
    const clock = freezeRuntimeClock(new Date("2026-12-20T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    try {
      const source = bundle();
      // The deleted community's slug sorts before the live one's.
      source.collections.set("communities", [
        { _id: oid(140), communityId: "old-club", domain, name: "Old club", slug: "a-old-club", deleted: true, enabled: true, creatorId: "owner-user" },
        { _id: oid(141), communityId: "club", domain, name: "Club", slug: "club", enabled: true, creatorId: "owner-user" },
      ]);
      source.collections.set("sequences", [
        {
          _id: oid(142),
          domain,
          sequenceId: "seq-142",
          creatorId: "owner-user",
          type: "sequence",
          title: "Welcome to the club",
          status: "draft",
          trigger: { type: "community:joined", data: "club" },
          filter: { aggregator: "or", filters: [] },
          report: {},
          emails: [{ emailId: "c1", subject: "Welcome", content: v0Email("welcome"), delayInMillis: 0, published: false }],
        },
      ]);
      source.collections.delete("rules");
      const report = await importSchoolBundle(runtime.db, { bundle: source, clock, mode: "apply", oneSchool: true });
      expect(report.status).toBe("imported");

      const communities = await runtime.db
        .select({ publicId: schema.communities.publicId, deletedAt: schema.communities.deletedAt })
        .from(schema.communities);
      const live = communities.find((row) => row.deletedAt === null)!;
      const deleted = communities.find((row) => row.deletedAt !== null)!;
      expect(deleted).toBeDefined();
      const [job] = await runtime.db
        .select()
        .from(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.type, EMAIL_IMPORT_JOB));
      const { plan } = job!.payload as unknown as EmailImportPayload;
      const trigger = JSON.stringify(plan.sequences[0]!.trigger);
      expect(trigger).toContain(live.publicId);
      expect(trigger).not.toContain(deleted.publicId);
    } finally {
      await runtime.close();
    }
  });

  it("plans nothing and queues nothing in a dry run", async () => {
    const clock = freezeRuntimeClock(new Date("2026-12-20T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    try {
      const report = await importSchoolBundle(runtime.db, { bundle: bundle(), clock, mode: "dry_run", oneSchool: true });
      expect(report.status).toBe("checked");
      expect(report.steps.find((item) => item.name === "email_data")!.counts).toMatchObject({ ready: 6 });
      const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
      expect(jobs).toEqual([]);
    } finally {
      await runtime.close();
    }
  });
});
