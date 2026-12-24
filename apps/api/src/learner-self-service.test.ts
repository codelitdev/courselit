import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type {
  ContactDataExport,
  ExportContactDataResult,
} from "@courselit/api-contract";
import { and, eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import * as schema from "./db/schema/index.js";
import { LEARNER_SELF_EXPORT_RATE_LIMIT } from "./learner-data-export.js";
import {
  ACCOUNT_DELETION_REQUESTED_NOTIFICATION_TYPE,
  DELETION_REQUEST_RATE_LIMIT,
  DELETION_REQUEST_REMINDER_MS,
  requestLearnerAccountDeletion,
} from "./learner-deletion-request.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

type Clock = { now(): Date; advance(ms: number): void };

function movableClock(start: string): Clock {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

let clock: Clock;
let runtime: Runtime;
let world: SeededWorld;
let admin: Record<string, string>;

async function signUp(email: string, name: string) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email,
      password: "learner-password-1",
      name,
    },
  });
  expect(response.status).toBe(201);
  const cookie = response.headers?.["Set-Cookie"]?.split(";", 1)[0];
  if (!cookie) throw new Error("missing_learner_cookie");
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        eq(schema.schoolAccounts.email, email),
      ),
    );
  return {
    headers: { cookie, "x-school-id": world.schoolA.publicId },
    account: account!,
  };
}

async function teamAccounts() {
  const rows = await runtime.db
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      isOwner: schema.memberships.isOwner,
      membershipId: schema.memberships.id,
    })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, world.schoolA.id));
  const owner = rows.find((row) => row.isOwner)!;
  const member = rows.find((row) => !row.isOwner)!;
  return { owner, member };
}

async function deletionNotifications(schoolAccountId: string) {
  return runtime.db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolId, world.schoolA.id),
        eq(schema.notifications.schoolAccountId, schoolAccountId),
        eq(schema.notifications.type, ACCOUNT_DELETION_REQUESTED_NOTIFICATION_TYPE),
      ),
    );
}

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  clock = movableClock("2026-05-01T00:00:00.000Z");
  runtime = await createPgliteRuntime({ clock });
  world = await seedWorld(runtime, clock);
  admin = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };
});

afterAll(async () => {
  await runtime.close();
});

describe.serial("learner data download", () => {
  it("gives a learner their own data as a zip and as JSON, and logs it", async () => {
    const learner = await signUp("self-export@example.com", "Self Exporter");

    const zipped = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/data-export",
      headers: learner.headers,
      body: { format: "zip" },
    });
    expect(zipped.status).toBe(200);
    const archive = zipped.body as ExportContactDataResult;
    expect(archive.fileName).toBe(
      `learner-data-${learner.account.publicId}-2026-05-01.zip`,
    );
    const files = unzipSync(Buffer.from(archive.contentBase64!, "base64"));
    const data = JSON.parse(strFromU8(files["data.json"]!)) as ContactDataExport;
    expect(data.contactId).toBe(learner.account.publicId);
    expect(data.profile).toMatchObject({
      email: "self-export@example.com",
      name: "Self Exporter",
      deletionRequestedAt: null,
    });

    const json = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/data-export",
      headers: learner.headers,
      body: {},
    });
    expect(json.status).toBe(200);
    expect((json.body as ExportContactDataResult).data?.contactId).toBe(
      learner.account.publicId,
    );

    const audits = await runtime.db
      .select()
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "contact.data_exported"),
          eq(schema.auditEvents.resourceId, learner.account.publicId),
        ),
      );
    expect(audits).toHaveLength(2);
    expect(audits.every((audit) => audit.actorId === learner.account.publicId)).toBe(
      true,
    );
  });

  it("allows a few downloads an hour", async () => {
    const learner = await signUp("eager-export@example.com", "Eager Exporter");
    const download = () =>
      dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/me/data-export",
        headers: learner.headers,
        body: { format: "json" },
      });
    for (let index = 0; index < LEARNER_SELF_EXPORT_RATE_LIMIT.limit; index += 1) {
      expect((await download()).status).toBe(200);
    }
    expect((await download()).status).toBe(429);
  });

  it("refuses a visitor without a learner session", async () => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/data-export",
      headers: { "x-school-id": world.schoolA.publicId },
      body: { format: "zip" },
    });
    expect(response.status).toBe(401);
  });
});

describe.serial("learner account deletion request", () => {
  it("records the request and tells the team members who can delete contacts", async () => {
    const { owner, member } = await teamAccounts();
    // The member cannot delete contacts, so is not told.
    await runtime.db
      .update(schema.memberships)
      .set({ isOwner: false, permissions: ["contacts:read"] })
      .where(eq(schema.memberships.id, member.membershipId));

    const learner = await signUp("leave-me@example.com", "Leaving Learner");
    const requested = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/deletion-request",
      headers: learner.headers,
      body: {},
    });
    expect(requested.status).toBe(200);
    expect(requested.body).toEqual({ deletionRequestedAt: "2026-05-01T00:00:00.000Z" });

    const me = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/me",
      headers: learner.headers,
    });
    expect(me.body).toMatchObject({ deletionRequestedAt: "2026-05-01T00:00:00.000Z" });

    const contact = await dispatch(runtime, {
      method: "GET",
      path: `/v1/contacts/${learner.account.publicId}`,
      headers: admin,
    });
    expect(contact.status).toBe(200);
    expect(contact.body).toMatchObject({
      deletionRequestedAt: "2026-05-01T00:00:00.000Z",
      status: "active",
    });

    const ownerAlerts = await deletionNotifications(owner.schoolAccountId);
    expect(ownerAlerts).toHaveLength(1);
    expect(ownerAlerts[0]).toMatchObject({
      title: "Account deletion requested",
      href: `/contacts/${learner.account.publicId}`,
    });
    expect(ownerAlerts[0]!.body).toContain("Leaving Learner (leave-me@example.com)");
    expect(await deletionNotifications(member.schoolAccountId)).toHaveLength(0);

    const [audit] = await runtime.db
      .select()
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "contact.deletion_requested"),
          eq(schema.auditEvents.resourceId, learner.account.publicId),
        ),
      );
    expect(audit?.actorId).toBe(learner.account.publicId);

    // Asking again within a week changes nothing.
    clock.advance(60_000);
    const repeated = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/deletion-request",
      headers: learner.headers,
      body: {},
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual({ deletionRequestedAt: "2026-05-01T00:00:00.000Z" });
    expect(await deletionNotifications(owner.schoolAccountId)).toHaveLength(1);

    // A week after the request the team is reminded, now including a member
    // who can delete contacts.
    await runtime.db
      .update(schema.schoolAccounts)
      .set({
        deletionRequestedAt: new Date(
          clock.now().getTime() - DELETION_REQUEST_REMINDER_MS - 1,
        ),
      })
      .where(eq(schema.schoolAccounts.id, learner.account.id));
    await runtime.db
      .update(schema.memberships)
      .set({ permissions: ["contacts:read", "contacts:delete"] })
      .where(eq(schema.memberships.id, member.membershipId));
    const reminded = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/deletion-request",
      headers: learner.headers,
      body: {},
    });
    expect(reminded.status).toBe(200);
    expect((reminded.body as { deletionRequestedAt: string }).deletionRequestedAt).toBe(
      clock.now().toISOString(),
    );
    const latest = await deletionNotifications(owner.schoolAccountId);
    expect(latest).toHaveLength(2);
    expect(latest.map((row) => row.title)).toContain(
      "Account deletion requested again",
    );
    expect(await deletionNotifications(member.schoolAccountId)).toHaveLength(1);
  });

  it("lets the learner ask again a few times a day, and always withdraw", async () => {
    const { owner } = await teamAccounts();
    const learner = await signUp("back-and-forth@example.com", "Back Forth");
    const send = (method: "POST" | "DELETE") =>
      dispatch(runtime, {
        method,
        path: "/v1/learner/me/deletion-request",
        headers: learner.headers,
        body: {},
      });
    const before = (await deletionNotifications(owner.schoolAccountId)).length;
    // Two at once count as one.
    const both = await Promise.all([send("POST"), send("POST")]);
    expect(both.map((response) => response.status)).toEqual([200, 200]);
    expect(await deletionNotifications(owner.schoolAccountId)).toHaveLength(before + 1);
    expect((await send("DELETE")).status).toBe(200);
    for (let index = 1; index < DELETION_REQUEST_RATE_LIMIT.limit; index += 1) {
      expect((await send("POST")).status).toBe(200);
      expect((await send("DELETE")).status).toBe(200);
    }
    const told = (await deletionNotifications(owner.schoolAccountId)).length;
    expect((await send("POST")).status).toBe(429);
    expect((await send("DELETE")).status).toBe(200);
    expect(await deletionNotifications(owner.schoolAccountId)).toHaveLength(told);
  });

  it("lets the learner withdraw the request, and tells the team", async () => {
    const { owner } = await teamAccounts();
    const learner = await signUp("changed-mind@example.com", "Changed Mind");
    const withdraw = () =>
      dispatch(runtime, {
        method: "DELETE",
        path: "/v1/learner/me/deletion-request",
        headers: learner.headers,
        body: {},
      });
    const withdrawals = async () =>
      (await deletionNotifications(owner.schoolAccountId)).filter(
        (row) =>
          row.title === "Account deletion request withdrawn" &&
          row.body.includes("changed-mind@example.com"),
      );

    // Nothing pending: nothing happens.
    const early = await withdraw();
    expect(early.status).toBe(200);
    expect(early.body).toEqual({ deletionRequestedAt: null });
    expect(await withdrawals()).toHaveLength(0);

    const requested = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/deletion-request",
      headers: learner.headers,
      body: {},
    });
    expect(requested.status).toBe(200);

    const withdrawn = await withdraw();
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body).toEqual({ deletionRequestedAt: null });
    const me = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/me",
      headers: learner.headers,
    });
    expect(me.body).toMatchObject({ deletionRequestedAt: null });
    const contact = await dispatch(runtime, {
      method: "GET",
      path: `/v1/contacts/${learner.account.publicId}`,
      headers: admin,
    });
    expect(contact.body).toMatchObject({ deletionRequestedAt: null });

    const told = await withdrawals();
    expect(told).toHaveLength(1);
    expect(told[0]!.href).toBe(`/contacts/${learner.account.publicId}`);
    const [audit] = await runtime.db
      .select()
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "contact.deletion_request_withdrawn"),
          eq(schema.auditEvents.resourceId, learner.account.publicId),
        ),
      );
    expect(audit?.actorId).toBe(learner.account.publicId);

    // Withdrawing twice tells nobody again; asking again is a fresh request.
    expect((await withdraw()).status).toBe(200);
    expect(await withdrawals()).toHaveLength(1);
    const again = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/deletion-request",
      headers: learner.headers,
      body: {},
    });
    expect((again.body as { deletionRequestedAt: string }).deletionRequestedAt).toBe(
      clock.now().toISOString(),
    );
  });

  it("refuses the school owner, who cannot be deleted", async () => {
    const { owner } = await teamAccounts();
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, owner.schoolAccountId));
    const result = await requestLearnerAccountDeletion(
      runtime.db,
      { schoolId: world.schoolA.id, account: account!, requestId: "req-owner" },
      clock,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("conflict");
  });

  it("refuses a visitor without a learner session", async () => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/me/deletion-request",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {},
    });
    expect(response.status).toBe(401);
  });
});
