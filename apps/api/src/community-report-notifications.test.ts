import { describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import { contentReportedAlertText } from "./community-report-notifications.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import type { SendSchoolEmailPayload } from "./school-emails.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const TYPE = "community_content_reported";

function learnerCookie(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

async function setUp() {
  process.env.AUTH_SECRET ??= "integration-test-auth-secret";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const now = clock.now();
  await runtime.db.insert(schema.schoolIntegrations).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    provider: "sendlit",
    server: "http://sendlit.test",
    externalId: world.schoolA.publicId,
    remoteTeamId: "team_a",
    encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
    status: "ready",
    createdAt: now,
    updatedAt: now,
  });
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  const [general] = await runtime.db
    .select({ publicId: schema.spaces.publicId })
    .from(schema.spaces)
    .where(
      and(
        eq(schema.spaces.schoolId, world.schoolA.id),
        eq(schema.spaces.name, "General"),
      ),
    );
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };

  /** A school account signed in on the storefront, optionally on the team. */
  const person = async (
    email: string,
    options: { permissions?: string[]; joins?: Array<"community" | string> } = {},
  ) => {
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email,
        password: "learner-password-1",
        name: email.split("@")[0],
      },
    });
    expect(signedUp.status).toBe(201);
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email));
    if (options.permissions) {
      await runtime.db.insert(schema.memberships).values({
        id: crypto.randomUUID(),
        publicId: `mem_${email.split("@")[0]}`,
        schoolId: world.schoolA.id,
        schoolAccountId: account!.id,
        isOwner: false,
        permissions: options.permissions,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    }
    for (const entity of options.joins ?? []) {
      await runtime.db.insert(schema.learnerMemberships).values({
        id: crypto.randomUUID(),
        publicId: `lrm_${crypto.randomUUID()}`,
        schoolId: world.schoolA.id,
        schoolAccountId: account!.id,
        entityType: entity === "community" ? "community" : "product",
        entityId: entity === "community" ? community!.publicId : entity,
        paymentPlanId: null,
        status: "active",
        role: null,
        isIncludedInPlan: false,
        parentMembershipId: null,
        joiningReason: "",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    }
    return {
      email,
      headers: {
        cookie: learnerCookie(signedUp),
        "x-school-id": world.schoolA.publicId,
      },
    };
  };

  const alerts = (email: string) =>
    runtime.db
      .select({
        title: schema.notifications.title,
        body: schema.notifications.body,
        href: schema.notifications.href,
      })
      .from(schema.notifications)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.notifications.schoolAccountId),
      )
      .where(
        and(
          eq(schema.schoolAccounts.email, email),
          eq(schema.notifications.type, TYPE),
        ),
      );
  const emails = async (email: string) => {
    const jobs = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
    return jobs
      .map((job) => job.payload as SendSchoolEmailPayload)
      .filter(
        (payload) =>
          payload.to === email && payload.subject.startsWith("Content reported"),
      );
  };
  const post = async (
    headers: Record<string, string>,
    spaceId: string,
    title = "Hello",
  ) => {
    const posted = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${spaceId}/posts`,
      headers,
      body: { title, content: "Some content." },
    });
    expect(posted.status).toBe(201);
    return (posted.body as { id: string }).id;
  };
  const report = async (
    headers: Record<string, string>,
    spaceId: string,
    body: {
      contentType: "post" | "comment" | "reply";
      contentId: string;
      reason: string;
    },
  ) => {
    const reported = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${spaceId}/reports`,
      headers,
      body,
    });
    expect(reported.status).toBe(201);
  };
  return {
    runtime,
    world,
    community: community!,
    generalId: general!.publicId,
    adminHeaders,
    person,
    alerts,
    emails,
    post,
    report,
  };
}

describe("community report notifications", () => {
  it("summarises the report and shortens long reasons", () => {
    expect(
      contentReportedAlertText({ contentType: "comment", reason: " Spam " }, "Club"),
    ).toEqual({
      title: "Content reported: Club",
      body: "A member reported a comment in “Club”. Reason: Spam",
    });
    expect(
      contentReportedAlertText({ contentType: "message", reason: "Rude" }, "Club").body,
    ).toBe("A member reported a direct message in “Club”. Reason: Rude");
    const long = contentReportedAlertText(
      { contentType: "post", reason: "x".repeat(500) },
      "Club",
    );
    expect(long.body.length).toBeLessThan(300);
    expect(long.body.endsWith("…")).toBe(true);
  });

  it("notifies the owner and moderators, never the reporter, and follows the email preference", async () => {
    const t = await setUp();
    const author = await t.person("author@example.com", { joins: ["community"] });
    // The reporter moderates the community too: they still hear nothing about their own report.
    const reporter = await t.person("reporter@example.com", {
      joins: ["community"],
      permissions: ["communities:moderate"],
    });
    const moderator = await t.person("moderator@example.com", {
      permissions: ["communities:moderate"],
    });
    // Writing in the community without moderating it is not enough.
    const writer = await t.person("writer@example.com", {
      permissions: ["communities:write"],
    });

    const postId = await t.post(author.headers, t.generalId);
    const own = await dispatch(t.runtime, {
      method: "POST",
      path: `/v1/learner/spaces/${t.generalId}/reports`,
      headers: author.headers,
      body: { contentType: "post", contentId: postId, reason: "Mine" },
    });
    expect(own.status).toBe(409);
    expect(own.body).toMatchObject({ details: { reason: "own_content" } });
    await t.report(reporter.headers, t.generalId, {
      contentType: "post",
      contentId: postId,
      reason: "Spam",
    });

    const expected = {
      title: `Content reported: ${t.community.name}`,
      body: `A member reported a post in “${t.community.name}”. Reason: Spam`,
      href: "/community/reports",
    };
    expect(await t.alerts(t.world.owner.email)).toEqual([expected]);
    expect(await t.alerts(moderator.email)).toEqual([expected]);
    expect(await t.alerts(reporter.email)).toHaveLength(0);
    expect(await t.alerts(writer.email)).toHaveLength(0);
    expect(await t.alerts(author.email)).toHaveLength(0);
    const ownerEmails = await t.emails(t.world.owner.email);
    expect(ownerEmails).toHaveLength(1);
    expect(ownerEmails[0]!.subject).toBe(`Content reported: ${t.community.name}`);
    expect(ownerEmails[0]!.html).toContain("/community/reports");
    expect(ownerEmails[0]!.html).toContain("School A");
    expect(await t.emails(reporter.email)).toHaveLength(0);

    // With email off, the owner still sees the report in the app but gets no email.
    const off = await dispatch(t.runtime, {
      method: "PATCH",
      path: `/v1/notification-preferences/${TYPE}`,
      headers: t.adminHeaders,
      body: { appEnabled: true, emailEnabled: false },
    });
    expect(off.status).toBe(200);
    const secondId = await t.post(author.headers, t.generalId, "Again");
    await t.report(reporter.headers, t.generalId, {
      contentType: "post",
      contentId: secondId,
      reason: "Spam again",
    });
    expect(await t.alerts(t.world.owner.email)).toHaveLength(2);
    expect(await t.emails(t.world.owner.email)).toHaveLength(1);
    expect(await t.emails(moderator.email)).toHaveLength(2);
    await t.runtime.close();
  });

  it("sends course discussion reports to those who manage products", async () => {
    const t = await setUp();
    const created = await dispatch(t.runtime, {
      method: "POST",
      path: "/v1/products",
      headers: t.adminHeaders,
      body: { kind: "course", title: "Watercolours" },
    });
    expect(created.status).toBe(201);
    const productId = (created.body as { id: string }).id;
    const enabled = await dispatch(t.runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: t.adminHeaders,
      body: { discussions: true },
    });
    expect(enabled.status).toBe(200);
    const [course] = await t.runtime.db
      .select({ publicId: schema.spaces.publicId })
      .from(schema.spaces)
      .innerJoin(
        schema.products,
        eq(schema.products.discussionSpaceId, schema.spaces.id),
      )
      .where(eq(schema.products.publicId, productId));

    const manager = await t.person("manager@example.com", {
      permissions: ["products:write"],
    });
    const moderator = await t.person("moderator@example.com", {
      permissions: ["communities:moderate"],
    });
    // Learners reach the discussion once the course is live.
    await t.runtime.db
      .update(schema.products)
      .set({ status: "published" })
      .where(eq(schema.products.publicId, productId));
    const buyer = await t.person("buyer@example.com", { joins: [productId] });
    const postId = await t.post(manager.headers, course!.publicId);
    await t.report(buyer.headers, course!.publicId, {
      contentType: "post",
      contentId: postId,
      reason: "Off topic",
    });

    const expected = {
      title: "Content reported: Watercolours",
      body: "A member reported a post in “Watercolours”. Reason: Off topic",
      href: `/products/${productId}/manage#set-discussions`,
    };
    expect(await t.alerts(t.world.owner.email)).toEqual([expected]);
    expect(await t.alerts(manager.email)).toEqual([expected]);
    expect(await t.alerts(moderator.email)).toHaveLength(0);
    expect(await t.alerts(buyer.email)).toHaveLength(0);
    await t.runtime.close();
  });
});
