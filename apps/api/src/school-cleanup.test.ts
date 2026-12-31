import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq, sql } from "drizzle-orm";
import {
  billingCheckoutAttempts,
  billingPlanStates,
  billingSubscriptions,
  billingWebhookEvents,
} from "./db/schema/billing.generated.js";
import * as schema from "./db/schema/index.js";
import type { MediaPurgeClient, TrashedFile } from "./media-lit-client.js";
import { MediaLitRequestError } from "./media-lit-client.js";
import type { MediaLitAsset } from "./media.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { readPublicBillingCatalog, startSchoolCheckout } from "./school-billing.js";
import { type CleanupDeps, cleanUpSchool, planSchoolCleanup } from "./school-cleanup.js";
import { parseCleanupArgs, runCleanup } from "./school-cleanup-cli.js";
import { checkSchoolSubdomain } from "./onboarding.js";
import { createSchool } from "./schools.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { jsonResponse } from "./sendlit-test-support.js";
import { createShadowUser } from "./shadow-users.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const PAST = new Date("2026-05-31T00:00:00.000Z");
const OPTIONS = { actor: "ops", reason: "lapsed" };

/** MediaLit with its trash; `fail` makes the next deletions fail. */
class FakeMedia implements MediaPurgeClient {
  live = new Map<string, string | null>();
  trash = new Map<string, string | null>();
  calls = 0;
  fail: Error | null = null;
  onDelete: (() => Promise<void>) | null = null;

  async getAsset({ mediaLitId }: { mediaLitId: string }) {
    this.calls += 1;
    if (!this.live.has(mediaLitId)) throw new MediaLitRequestError(404);
    return { mediaLitId, group: this.live.get(mediaLitId)! } as MediaLitAsset;
  }
  async deleteAsset({ mediaLitId }: { mediaLitId: string }) {
    this.calls += 1;
    await this.onDelete?.();
    if (this.fail) throw this.fail;
    if (!this.live.has(mediaLitId)) throw new MediaLitRequestError(404);
    this.trash.set(mediaLitId, this.live.get(mediaLitId)!);
    this.live.delete(mediaLitId);
  }
  async listGroupPage(group: string, page: number) {
    this.calls += 1;
    const ids = [...this.live].filter(([, value]) => value === group).map(([id]) => id);
    // Two to a page, so paging is exercised.
    const part = ids.slice((page - 1) * 2, page * 2);
    return { ids: part, last: part.length === 0 };
  }
  async listTrashPage(page: number) {
    this.calls += 1;
    const all: TrashedFile[] = [...this.trash].map(([mediaLitId, group]) => ({ mediaLitId, group }));
    const items = all.slice((page - 1) * 2, page * 2);
    return { items, last: items.length === 0 };
  }
  async deleteFromTrash(mediaLitId: string) {
    this.calls += 1;
    if (!this.trash.delete(mediaLitId)) throw new MediaLitRequestError(404);
  }
}

/** SendLit's team deletion: under way for `polls` requests, then completed. */
class FakeMail {
  teams = new Map<string, { externalId: string; state: "live" | "in_progress" | "completed" }>();
  calls = 0;
  down = false;
  polls = 2;
  /** Answers every request instead, when set. */
  answer: (() => Response) | null = null;

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    this.calls += 1;
    if (this.down) return jsonResponse({ error: "unavailable" }, 503);
    if (this.answer) return this.answer();
    const request = new Request(input as string, init);
    if (request.headers.get("authorization") !== "Bearer org") {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const id = /^\/provisioning\/teams\/(\w+)\/purge$/.exec(new URL(request.url).pathname)?.[1];
    const team = this.teams.get(id ?? "");
    if (request.method === "GET") {
      return !team || team.state === "live"
        ? jsonResponse({ error: "team_purge_not_found" }, 404)
        : jsonResponse({ status: team.state });
    }
    if (!team) return jsonResponse({ error: "team_not_found" }, 404);
    const body = (await request.json()) as { externalId?: string };
    if (body.externalId !== team.externalId) {
      return jsonResponse({ error: "external_id_mismatch" }, 409);
    }
    if (team.state === "live") team.state = "in_progress";
    else if (team.state === "in_progress" && --this.polls <= 0) team.state = "completed";
    return jsonResponse({ status: team.state }, team.state === "completed" ? 200 : 202);
  };
}

let runtime: Runtime;
let world: SeededWorld;
let clock: ReturnType<typeof freezeRuntimeClock>;
let media: FakeMedia;
let mail: FakeMail;
let provider: MemoryPaymentProvider;
let deps: CleanupDeps;
let shared: string;
let onlyA: string;
let shadow: string;
/** Rows of school B that don't carry its id themselves. */
let keptIds: string[];

type Row = { table: string; row: string };

async function everyRow(): Promise<Row[]> {
  const tables = (await runtime.db.execute(sql`
    SELECT relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY relname
  `)) as unknown as { rows: { name: string }[] };
  const all: Row[] = [];
  for (const { name } of tables.rows) {
    const rows = (await runtime.db.execute(
      sql`SELECT to_jsonb(t)::text AS row FROM ${sql.identifier(name)} t`,
    )) as unknown as { rows: { row: string }[] };
    for (const { row } of rows.rows) all.push({ table: name, row });
  }
  return all;
}

const mentions = (rows: Row[], ids: string[]) =>
  rows
    .filter(({ row }) => ids.some((id) => row.includes(id)))
    .map(({ table, row }) => `${table} ${row}`)
    .sort();

async function user(email: string): Promise<string> {
  const id = uuidv7(clock);
  await runtime.db
    .insert(schema.user)
    .values({ id, name: email, email, emailVerified: true, createdAt: NOW, updatedAt: NOW });
  return id;
}

async function join(schoolId: string, userId: string, email: string): Promise<string> {
  const id = uuidv7(clock);
  await runtime.db.insert(schema.schoolAccounts).values({
    id,
    publicId: createPublicId("sacc", clock),
    schoolId,
    userId,
    email,
    displayName: email,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return id;
}

async function file(schoolId: string, mediaLitId: string, group: string | null = null) {
  await runtime.db.insert(schema.media).values({
    id: uuidv7(clock),
    publicId: createPublicId("med", clock),
    schoolId,
    mediaLitId,
    mediaLitGroup: group,
    canonicalUrl: `https://media.test/${mediaLitId}`,
    fileName: `${mediaLitId}.png`,
    mimeType: "image/png",
    byteSize: 1000,
    kind: "image",
    createdBy: world.owner.id,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

/** A product and a community, each with a learner's running subscription. */
async function sell(schoolId: string, accountId: string, tag: string) {
  const { db } = runtime;
  const times = { createdAt: NOW, updatedAt: NOW };
  const ids = Array.from({ length: 7 }, () => uuidv7(clock));
  const [product, planP, planC, attemptP, attemptC, payP, payC] = ids as [
    string, string, string, string, string, string, string,
  ];
  await db.insert(schema.products).values({
    id: product,
    publicId: createPublicId("prd", clock),
    schoolId,
    title: tag,
    slug: `product-${tag}`,
    kind: "course",
    createdBy: world.owner.id,
    ...times,
  });
  // Every school has one community, which the seed made.
  const [{ id: community } = { id: "" }] = await db
    .select({ id: schema.communities.id })
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, schoolId));
  for (const [id, entityType, entityId] of [
    [planP, "product", product],
    [planC, "community", community],
  ] as const) {
    await db.insert(schema.storefrontPlans).values({
      id,
      publicId: createPublicId("plan", clock),
      schoolId,
      entityType,
      entityId,
      name: "Monthly",
      kind: "subscription",
      amountMinor: 1000,
      currency: "USD",
      createdBy: world.owner.id,
      ...times,
    } as typeof schema.storefrontPlans.$inferInsert);
  }
  const attempt = {
    schoolId,
    schoolAccountId: accountId,
    provider: "stripe" as const,
    status: "paid" as const,
    currency: "USD",
    amountMinor: 1000,
    ...times,
  };
  await db.insert(schema.storefrontCheckoutAttempts).values({
    ...attempt,
    id: attemptP,
    publicId: createPublicId("chk", clock),
    productId: product,
    planId: planP,
    idempotencyKey: `p-${tag}`,
  });
  await db.insert(schema.communityCheckoutAttempts).values({
    ...attempt,
    id: attemptC,
    publicId: createPublicId("chk", clock),
    communityId: community,
    planId: planC,
    idempotencyKey: `c-${tag}`,
  } as typeof schema.communityCheckoutAttempts.$inferInsert);
  for (const [kind, checkoutId, paymentId] of [
    ["p", attemptP, payP],
    ["c", attemptC, payC],
  ] as const) {
    const payments = kind === "p" ? schema.storefrontPayments : schema.communityPayments;
    const invoices = kind === "p" ? schema.storefrontInvoices : schema.communityInvoices;
    const subscriptions = kind === "p" ? schema.storefrontSubscriptions : schema.communitySubscriptions;
    await db.insert(payments).values({
      id: paymentId,
      publicId: createPublicId("pay", clock),
      checkoutId,
      providerPaymentId: `pay-${kind}-${tag}`,
      kind: "subscription",
      status: "succeeded",
      currency: "USD",
      amountMinor: 1000,
      occurredAt: NOW,
      ...times,
    });
    await db.insert(invoices).values({
      id: uuidv7(clock),
      publicId: createPublicId("inv", clock),
      checkoutId,
      paymentId,
      status: "paid",
      currency: "USD",
      amountMinor: 1000,
      issuedAt: NOW,
      ...times,
    });
    await db.insert(subscriptions).values({
      id: uuidv7(clock),
      publicId: createPublicId("sub", clock),
      checkoutId,
      providerSubscriptionId: `sub-${kind}-${tag}`,
      status: "active",
      ...times,
    });
  }
  return [attemptP, attemptC];
}

/** Pays for a CourseLit plan in the fake provider, webhook included. */
async function pay(schoolId: string) {
  const { billing, fake } = runtime.billing;
  const catalog = await readPublicBillingCatalog(billing);
  const started = await startSchoolCheckout({
    db: runtime.db,
    billing: runtime.billing,
    clock,
    principalId: world.owner.id,
    schoolInternalId: schoolId,
    plan: "pro",
    interval: "month",
    catalogRevision: catalog.catalogRevision!,
    returnUrl: "https://app.test/billing",
    session: { id: `session-${schoolId}`, createdAt: NOW },
  });
  if (!started.ok) throw new Error(started.error.code);
  const [attempt] = await runtime.db
    .select()
    .from(billingCheckoutAttempts)
    .where(eq(billingCheckoutAttempts.billableEntityId, schoolId));
  const paid = await fake.simulatePayment(attempt!.providerCheckoutSessionId!);
  await billing.ingestWebhook({
    provider: "fake",
    raw: fake.signWebhook(
      JSON.stringify({
        type: "subscription.active",
        data: {
          subscription_id: paid.providerSubscriptionId,
          metadata: { checkoutAttemptId: attempt!.attemptId },
        },
      }),
    ),
  });
  await billing.runWebhookInboxBatch({ workerId: "test" });
}

const statusOf = async (schoolId: string) =>
  (await runtime.db.select().from(schema.schools).where(eq(schema.schools.id, schoolId)))[0]?.status;

const clean = (options: Partial<Parameters<typeof cleanUpSchool>[2]> = {}) =>
  cleanUpSchool(deps, world.schoolA.id, { ...OPTIONS, ...options });

describe("schools:cleanup", () => {
  beforeEach(async () => {
    clock = freezeRuntimeClock(NOW);
    runtime = await createPgliteRuntime({ clock });
    world = await seedWorld(runtime, clock);
    media = new FakeMedia();
    mail = new FakeMail();
    provider = new MemoryPaymentProvider();
    const { db } = runtime;
    const { schoolA, schoolB } = world;

    // The seed puts it on a paid plan.
    await db.delete(billingPlanStates).where(eq(billingPlanStates.billableEntityId, schoolA.id));
    await db.delete(billingSubscriptions).where(eq(billingSubscriptions.billableEntityId, schoolA.id));
    await db
      .delete(billingCheckoutAttempts)
      .where(eq(billingCheckoutAttempts.billableEntityId, schoolA.id));

    shared = await user("shared@example.com");
    onlyA = await user("only-a@example.com");
    const accountA = await join(schoolA.id, shared, "shared@example.com");
    await join(schoolA.id, onlyA, "only-a@example.com");
    const accountB = await join(schoolB.id, shared, "shared@example.com");
    shadow = (await createShadowUser(db, { schoolId: schoolA.id, name: "SSO" }, clock)).id;
    await join(schoolA.id, shadow, "sso@example.com");

    await sell(schoolA.id, accountA, "a");
    keptIds = [...(await sell(schoolB.id, accountB, "b")), world.schoolB.id];

    // Both libraries list "both"; "loose" is a file no library lists any more.
    for (const id of ["a1", "a2", "both"]) await file(schoolA.id, id);
    for (const id of ["b1", "both"]) await file(schoolB.id, id, id === "both" ? schoolA.id : null);
    for (const id of ["a1", "a2", "both", "loose"]) media.live.set(id, schoolA.id);
    media.live.set("b1", schoolB.id);
    media.trash.set("a-trashed", schoolA.id);
    media.trash.set("b-trashed", schoolB.id);

    for (const [school, key] of [
      [schoolA, "keyA"],
      [schoolB, "keyB"],
    ] as const) {
      mail.teams.set(`team_${key}`, { externalId: school.id, state: "live" });
      await db.delete(schema.schoolIntegrations).where(eq(schema.schoolIntegrations.schoolId, school.id));
      await db.insert(schema.schoolIntegrations).values({
        id: uuidv7(clock),
        schoolId: school.id,
        provider: "sendlit",
        server: "http://sendlit.test",
        externalId: school.id,
        remoteTeamId: `team_${key}`,
        encryptedTeamKey: encryptIntegrationSecret(key),
        status: "ready",
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
    await db.delete(schema.schoolTrials);
    await db
      .update(schema.schools)
      .set({ status: "read_only", graceEndsAt: PAST })
      .where(eq(schema.schools.id, schoolA.id));
    await db.update(schema.user).set({ image: "https://media.test/a1" }).where(eq(schema.user.id, world.owner.id));

    deps = {
      db,
      clock,
      billing: runtime.billing.billing,
      sendLit: { server: "http://sendlit.test", provisioningApiKey: "org" },
      sendLitFetch: mail.fetch,
      mediaLit: media,
      paymentProvider: provider,
      sleep: async () => undefined,
    };
  });

  afterEach(() => runtime.close());

  it("changes nothing and calls nobody in a dry run", async () => {
    const before = await everyRow();
    const lines: string[] = [];
    const code = await runCleanup({ names: null, delete: null }, deps, {
      out: (line) => lines.push(line),
      mediaLit: () => {
        throw new Error("not in a dry run");
      },
    });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("school-a");
    expect(lines.join("\n")).not.toContain("school-b");
    expect(lines.at(-1)).toContain("1 of 1 schools would be deleted");
    expect(await everyRow()).toEqual(before);
    expect(media.calls + mail.calls).toBe(0);
  });

  it("deletes a lapsed school everywhere and leaves the other school untouched", async () => {
    // A CourseLit plan it had, and its trial, both over.
    await pay(world.schoolA.id);
    await runtime.db
      .update(billingSubscriptions)
      .set({ status: "expired", paidThroughAt: PAST, currentPeriodEndsAt: PAST, trialEndsAt: PAST })
      .where(eq(billingSubscriptions.billableEntityId, world.schoolA.id));
    await runtime.db.update(schema.schools).set({ status: "read_only", graceEndsAt: PAST }).where(eq(schema.schools.id, world.schoolA.id));
    await runtime.db.delete(schema.schoolTrials);
    const before = mentions(await everyRow(), keptIds);

    const result = await clean();
    expect(result).toMatchObject({ outcome: "deleted" });
    expect(result.notes.join("\n")).toContain("1 files kept");

    const after = await everyRow();
    expect(mentions(after, keptIds)).toEqual(before);
    // Only the record of the deletion and the used trial still name it. The
    // shared file's group is its own school id at the media service.
    const left = mentions(after, [world.schoolA.id]).map((row) => row.split(" ", 1)[0]);
    expect(new Set(left)).toEqual(new Set(["platform_audit_events", "school_trials", "media"]));
    expect(left.filter((table) => table === "media")).toHaveLength(1);

    const users = await runtime.db.select().from(schema.user);
    const ids = users.map((row) => row.id);
    expect(ids).toContain(world.owner.id);
    expect(ids).toContain(world.member.id);
    expect(ids).toContain(shared);
    expect(ids).not.toContain(onlyA);
    expect(ids).not.toContain(shadow);
    expect(users.find((row) => row.id === world.owner.id)?.image).toBeNull();

    expect([...media.live.keys()].sort()).toEqual(["b1", "both"]);
    expect([...media.trash.keys()]).toEqual(["b-trashed"]);
    expect(mail.teams.get("team_keyA")!.state).toBe("completed");
    expect(mail.teams.get("team_keyB")!.state).toBe("live");
    expect(provider.cancelledSubscriptions.sort()).toEqual(["sub-c-a", "sub-p-a"]);

    const events = await runtime.db.select().from(schema.platformAuditEvents);
    expect(events.every((event) => event.actor === "ops")).toBe(true);
    expect(events.some((event) => event.reason?.startsWith("deleted (lapsed)"))).toBe(true);
    // Its subdomain is held for 90 days, except from its owner.
    const claim = (principalId: string) =>
      createSchool(
        runtime.db,
        { name: "New", subdomain: "school-a", locale: "en", currency: "USD", principalId, requestId: "r" },
        clock,
      );
    const isFree = async (userId: string, at = NOW) =>
      (await checkSchoolSubdomain(runtime.db, "school-a", userId, at)).available;
    expect(await claim(shared)).toMatchObject({
      ok: false,
      error: { safeDetails: { reason: "subdomain_taken" } },
    });
    expect(await isFree(shared)).toBe(false);
    expect(await isFree(shared, new Date(NOW.getTime() + 90 * 86_400_000 - 1))).toBe(false);
    expect(await isFree(shared, new Date(NOW.getTime() + 90 * 86_400_000))).toBe(true);
    expect(await isFree(world.owner.id)).toBe(true);
    expect((await claim(world.owner.id)).ok).toBe(true);

    expect(await clean()).toMatchObject({ outcome: "skipped", notes: ["it is already gone"] });
  });

  it("deletes what the school's import from v0 recorded, but not another school's", async () => {
    const { db } = runtime;
    const run = async (schools: string[], email: string) => {
      const id = uuidv7(clock);
      await db.insert(schema.migrationRuns).values({
        id,
        sourceSystem: "v0",
        scope: "users",
        mode: "apply",
        status: "succeeded",
        startedAt: NOW,
      });
      for (const schoolId of schools) {
        await db.insert(schema.migrationMappings).values({
          id: uuidv7(clock),
          sourceSystem: "v0",
          sourceCollection: "users",
          sourceId: uuidv7(clock),
          targetTable: "school_accounts",
          targetId: "x",
          schoolId,
          runId: id,
          createdAt: NOW,
        });
      }
      await db.insert(schema.migrationRejections).values({
        id: uuidv7(clock),
        runId: id,
        sourceSystem: "v0",
        sourceCollection: "users",
        code: "learner_conflict",
        details: { email },
        createdAt: NOW,
      });
    };
    await run([world.schoolA.id], "a@example.com");
    await run([world.schoolB.id], "b@example.com");
    await run([world.schoolA.id, world.schoolB.id], "both@example.com");
    expect((await clean()).outcome).toBe("deleted");
    const left = await db.select().from(schema.migrationRejections);
    expect(left.map((row) => row.details?.email).sort()).toEqual([
      "b@example.com",
      "both@example.com",
    ]);
    expect(await db.select().from(schema.migrationMappings)).toHaveLength(2);
  });

  it("leaves schools in every other state alone, even when named", async () => {
    for (const status of ["active", "pending_checkout", "imported", "suspended", "maintenance", "migrating"] as const) {
      await runtime.db.update(schema.schools).set({ status }).where(eq(schema.schools.id, world.schoolA.id));
      expect(await clean()).toMatchObject({ outcome: "skipped", notes: [`it is ${status}`] });
      expect((await planSchoolCleanup(deps, null)).schools).toEqual([]);
    }
    await runtime.db
      .update(schema.schools)
      .set({ status: "read_only", graceEndsAt: new Date(NOW.getTime() + 1) })
      .where(eq(schema.schools.id, world.schoolA.id));
    expect((await clean()).outcome).toBe("skipped");
    expect(media.calls + mail.calls).toBe(0);
  });

  it("also deletes a school already marked deleted", async () => {
    await runtime.db
      .update(schema.schools)
      .set({ status: "deleted", graceEndsAt: null })
      .where(eq(schema.schools.id, world.schoolA.id));
    expect((await planSchoolCleanup(deps, null)).schools).toHaveLength(1);
    expect((await clean()).outcome).toBe("deleted");
  });

  it("puts back a school that pays at the last moment", async () => {
    let checks = 0;
    deps.billing = {
      commercialState: runtime.billing.billing.commercialState,
      getBillableEntityBillingBlockers: async (...args) => {
        checks += 1;
        // After it was found unpaid and marked deleted.
        if (checks === 2) await pay(world.schoolA.id);
        return runtime.billing.billing.getBillableEntityBillingBlockers(...args);
      },
    };
    expect((await clean()).outcome).toBe("skipped");
    expect(await statusOf(world.schoolA.id)).toBe("active");
    expect(media.calls).toBe(0);
    expect(mail.teams.get("team_keyA")!.state).toBe("live");
    expect(provider.cancelledSubscriptions).toEqual([]);
  });

  it("keeps the rows of a school that pays while its files are deleted", async () => {
    media.onDelete = async () => {
      media.onDelete = null;
      await pay(world.schoolA.id);
    };
    const result = await clean();
    expect(result.outcome).toBe("failed");
    expect(result.notes[0]).toContain("refund it");
    expect(await statusOf(world.schoolA.id)).toBe("deleted");
  });

  it("skips a school with an open checkout, a pending billing event, a trial or unreadable billing", async () => {
    const real = deps.billing;
    deps.billing = {
      ...real,
      commercialState: async () => {
        throw new Error("connection lost");
      },
    } as CleanupDeps["billing"];
    expect((await clean()).notes[0]).toContain("couldn't be read (connection lost)");
    deps.billing = real;

    await runtime.db.insert(schema.schoolTrials).values({
      id: uuidv7(clock),
      userId: world.owner.id,
      normalizedEmail: "owner@example.com",
      schoolId: world.schoolA.id,
      startedAt: PAST,
      endsAt: new Date(NOW.getTime() + 1000),
    });
    expect((await clean()).notes[0]).toContain("free trial");
    await runtime.db.delete(schema.schoolTrials);

    await pay(world.schoolA.id);
    await runtime.db.update(schema.schools).set({ status: "read_only", graceEndsAt: PAST }).where(eq(schema.schools.id, world.schoolA.id));
    expect((await clean()).notes[0]).toContain("CourseLit subscription");
    await runtime.db.update(billingSubscriptions).set({ status: "expired", paidThroughAt: PAST });
    await runtime.db.update(billingCheckoutAttempts).set({ status: "open" });
    expect((await clean()).notes[0]).toContain("checkout open");
    await runtime.db.update(billingCheckoutAttempts).set({ status: "completed" });
    await runtime.db.update(billingWebhookEvents).set({ status: "pending" });
    expect((await clean()).notes[0]).toContain("wasn't applied");
    expect(await statusOf(world.schoolA.id)).toBe("read_only");
    expect(media.calls + mail.calls).toBe(0);
  });

  for (const service of ["media", "email"] as const) {
    it(`keeps the rows when the ${service} service fails, and finishes on the next run`, async () => {
      if (service === "media") media.fail = new MediaLitRequestError(503);
      // Down once the deletion was asked for.
      else {
        media.onDelete = async () => {
          mail.down = true;
        };
      }
      const failed = await clean();
      expect(failed.outcome).toBe("failed");
      expect(failed.notes[0]).toContain("run this again");
      expect(await statusOf(world.schoolA.id)).toBe("deleted");
      expect(await runtime.db.select().from(schema.media).where(eq(schema.media.schoolId, world.schoolA.id))).toHaveLength(3);

      media.fail = null;
      media.onDelete = null;
      mail.down = false;
      expect((await clean()).outcome).toBe("deleted");
      expect([...media.live.keys()].sort()).toEqual(["b1", "both"]);
      expect(mail.teams.get("team_keyA")!.state).toBe("completed");
      // Not cancelled a second time.
      expect(provider.cancelledSubscriptions).toHaveLength(2);
    });
  }

  it("touches nothing when the mailing service can't delete the team", async () => {
    const before = await everyRow();
    for (const [answer, outcome, note] of [
      [() => jsonResponse({ error: "organization_scope_required" }, 403), "skipped", "teams:purge"],
      // An older server doesn't know the route: not "already gone".
      [() => new Response("Cannot GET /provisioning", { status: 404 }), "skipped", "upgrade it"],
      [() => jsonResponse({ error: "unavailable" }, 503), "failed", "nothing was changed"],
    ] as const) {
      mail.answer = answer;
      const result = await clean();
      expect(result.outcome).toBe(outcome);
      expect(result.notes[0]).toContain(note);
    }
    expect(await everyRow()).toEqual(before);
    expect(media.calls).toBe(0);
    expect(provider.cancelledSubscriptions).toEqual([]);
  });

  it("deletes a mailing team that was created while the school was being checked", async () => {
    const { db } = runtime;
    const mine = eq(schema.schoolIntegrations.schoolId, world.schoolA.id);
    await db.update(schema.schoolIntegrations).set({ remoteTeamId: null }).where(mine);
    const cancel = provider.cancelSubscription.bind(provider);
    provider.cancelSubscription = async (id: string) => {
      await db.update(schema.schoolIntegrations).set({ remoteTeamId: "team_keyA" }).where(mine);
      return cancel(id);
    };
    expect((await clean()).outcome).toBe("deleted");
    expect(mail.teams.get("team_keyA")!.state).toBe("completed");
  });

  it("accepts a team that is already gone, but no other refusal", async () => {
    const team = mail.teams.get("team_keyA")!;
    team.externalId = "someone-else";
    const refused = await clean();
    expect(refused.outcome).toBe("failed");
    expect(refused.notes[0]).toContain("external_id_mismatch");
    expect(team.state).toBe("live");
    // Nothing irreversible happened to its files yet.
    expect(media.live.has("a1")).toBe(true);

    mail.teams.delete("team_keyA");
    expect((await clean()).outcome).toBe("deleted");
  });

  it("gives up waiting for a deletion that never finishes, and keeps the rows", async () => {
    mail.polls = Number.POSITIVE_INFINITY;
    const result = await clean();
    expect(result.outcome).toBe("failed");
    expect(result.notes[0]).toContain("still deleting");
    expect(await statusOf(world.schoolA.id)).toBe("deleted");
  });

  it("refuses when learner subscriptions can't be cancelled, unless they were handled", async () => {
    provider.failCancellations = true;
    const refused = await clean();
    expect(refused.outcome).toBe("skipped");
    expect(refused.notes[0]).toContain("couldn't be cancelled");
    expect(await statusOf(world.schoolA.id)).toBe("read_only");
    expect(media.calls).toBe(0);
    expect(mail.teams.get("team_keyA")!.state).toBe("live");

    deps.paymentProvider = undefined;
    expect((await clean()).notes[0]).toContain("--subscriptions-handled");
    expect((await clean({ subscriptionsHandled: true })).outcome).toBe("deleted");
  });

  it("asks what to do with files moved from v0", async () => {
    await file(world.schoolA.id, "moved", "old-school");
    media.live.set("moved", "old-school");
    expect((await planSchoolCleanup(deps, null)).schools[0]).toMatchObject({
      blocked: null,
      needs: expect.stringContaining("--moved-files"),
    });
    expect((await clean()).notes[0]).toContain("--moved-files");
    expect(await statusOf(world.schoolA.id)).toBe("read_only");
    const kept = await clean({ movedFiles: "keep" });
    expect(kept.notes.join("\n")).toContain("1 files moved from v0 kept");
    expect(media.live.has("moved")).toBe(true);
  });

  it("deletes moved files when told to, but never another school's file", async () => {
    await file(world.schoolA.id, "moved", "old-school");
    await file(world.schoolA.id, "wrong", "old-school");
    media.live.set("moved", "old-school");
    media.live.set("wrong", "someone-else");
    expect((await clean({ movedFiles: "delete" })).outcome).toBe("deleted");
    expect(media.live.has("moved")).toBe(false);
    expect(media.live.has("wrong")).toBe(true);
  });

  it("waits for a background job of the school that is still running", async () => {
    const job = { provider: "sendlit" as const, attempts: 0, revision: 1, nextAttemptAt: NOW, createdAt: NOW, updatedAt: NOW };
    await runtime.db.insert(schema.integrationOutboxJobs).values({
      ...job,
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      type: "sync_plan_features",
      status: "processing",
    });
    expect((await clean()).notes[0]).toContain("still running");
    await runtime.db.update(schema.integrationOutboxJobs).set({ status: "done" });
    expect((await clean()).outcome).toBe("deleted");
  });

  it("knows what happens to every table", async () => {
    const links = (await runtime.db.execute(sql`
      SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent
      FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'c'
    `)) as unknown as { rows: { child: string; parent: string }[] };
    const gone = new Set(["schools"]);
    for (let size = 0; size !== gone.size; ) {
      size = gone.size;
      for (const { child, parent } of links.rows) if (gone.has(parent)) gone.add(child);
    }
    const tables = (await runtime.db.execute(sql`
      SELECT relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
    `)) as unknown as { rows: { name: string }[] };
    // A new table here needs a decision: delete its rows in school-cleanup.ts,
    // or say why they stay.
    expect(tables.rows.map((row) => row.name).filter((name) => !gone.has(name)).sort()).toEqual(
      [
        // Deleted by name.
        "billing_checkout_attempts",
        "billing_plan_change_attempts",
        "billing_plan_states",
        "billing_reconciliation_jobs",
        "billing_subscriptions",
        "billing_webhook_events",
        "community_invoices",
        "community_payments",
        "community_subscriptions",
        "migration_mappings",
        "migration_rejections",
        "migration_runs",
        "storefront_invoices",
        "storefront_payments",
        "storefront_subscriptions",
        // Kept on purpose: see the top of school-cleanup.ts.
        "billing_provider_customers",
        "held_subdomains",
        "platform_audit_events",
        "platform_marketing_contacts",
        "school_trials",
        // CourseLit logins; a learner's own goes with the user.
        "account",
        "session",
        "user",
        "verification",
        "oauth_access_token",
        "oauth_client",
        "oauth_client_assertion",
        "oauth_client_resource",
        "oauth_consent",
        "oauth_refresh_token",
        "oauth_resource",
        "jwks",
        // Not about one school.
        "billing_catalog_revision_items",
        "billing_catalog_revisions",
        "billing_price_entries",
      ].sort(),
    );
  });
});

describe("schools:cleanup arguments", () => {
  const args = (line: string) => parseCleanupArgs(line.split(" ").filter(Boolean));

  it("is a dry run unless told to delete", () => {
    expect(args("")).toEqual({ names: null, delete: null });
    expect(args("school-a")).toEqual({ names: ["school-a"], delete: null });
    expect(args("school-a --delete --actor me --reason lapsed")).toMatchObject({
      names: ["school-a"],
      delete: { actor: "me", reason: "lapsed", mediaRequestsPerMinute: 60 },
    });
  });

  it("refuses anything incomplete, unknown or too broad", () => {
    for (const line of [
      "--delete --actor me --reason why",
      "a --all",
      "a --delete --reason why",
      "a --delete --actor me",
      "a --delet",
      "--all --delete --actor me --reason why --subscriptions-handled",
      "a --delete --actor me --reason why --moved-files maybe",
      "a --delete --actor me --reason why --media-requests-per-minute 0",
    ]) {
      expect(() => args(line)).toThrow();
    }
  });
});
