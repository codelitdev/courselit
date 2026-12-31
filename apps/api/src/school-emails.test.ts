import { describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { runQueuedNotificationFanouts } from "./notification-fanout-jobs.js";
import { dispatch } from "./dispatch.js";
import { learnerCodeEmail } from "./learner-sign-in.js";
import { processNextSystemEmailJob } from "./integration-provisioning.js";
import {
  createLearnerNotification,
  updateLearnerNotificationPreference,
} from "./notifications.js";
import { createLearnerSpacePost, followSpace } from "./spaces.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { queueSchoolEmails } from "./school-email-batch.js";
import { emailTimeZone, queueSchoolEmail, type SendSchoolEmailPayload } from "./school-emails.js";
import { addLiveDownloadFile } from "./test-download-files.js";
import { seedWorld } from "./seed.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const sendLitConfig = {
  server: "http://sendlit.test",
  provisioningApiKey: "provisioning-key",
};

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
    server: sendLitConfig.server,
    externalId: world.schoolA.publicId,
    remoteTeamId: "team_a",
    encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
    status: "ready",
    createdAt: now,
    updatedAt: now,
  });
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const created = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: adminHeaders,
    body: { kind: "download", title: "Starter kit", slug: "starter-kit" },
  });
  expect(created.status).toBe(201);
  const productId = (created.body as { id: string }).id;
  await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: { name: "Free", kind: "free", amountMinor: 0 },
  });
  await addLiveDownloadFile(runtime.db, clock, productId);
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: adminHeaders,
    body: { status: "published" },
  });
  return { clock, runtime, world, adminHeaders, productId };
}

async function queuedEmails(runtime: Awaited<ReturnType<typeof setUp>>["runtime"]) {
  const jobs = await runtime.db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
  return jobs.map((job) => job.payload as SendSchoolEmailPayload);
}

describe("emailTimeZone", () => {
  it("is the school's zone, or UTC without a usable one", () => {
    expect(emailTimeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(emailTimeZone(null)).toBe("UTC");
    expect(emailTimeZone("Mars/Olympus")).toBe("UTC");
  });
});

describe("school emails", () => {
  it("tells a learner once when a creator gives them access", async () => {
    const { runtime, adminHeaders, productId } = await setUp();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const granted = await dispatch(runtime, {
        method: "POST",
        path: "/v1/memberships",
        headers: adminHeaders,
        body: { productId, email: "buyer@example.com", name: "Buyer" },
      });
      expect(granted.status).toBe(201);
    }
    const emails = await queuedEmails(runtime);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({
      to: "buyer@example.com",
      subject: "You have been invited to Starter kit | School A",
    });
    expect(emails[0]!.html).toContain(`/dashboard/courses/${productId}`);
    await runtime.close();
  });

  it("writes learner emails in the school's language", async () => {
    const { runtime, adminHeaders, productId, world } = await setUp();
    await runtime.db
      .update(schema.schools)
      .set({ locale: "de" })
      .where(eq(schema.schools.id, world.schoolA.id));
    const granted = await dispatch(runtime, {
      method: "POST",
      path: "/v1/memberships",
      headers: adminHeaders,
      body: { productId, email: "buyer@example.com", name: "Buyer" },
    });
    expect(granted.status).toBe(201);
    const [email] = await queuedEmails(runtime);
    expect(email?.subject).toBe("Du wurdest zu Starter kit eingeladen | School A");
    expect(email?.html).toContain('<html lang="de">');
    expect(email?.html).toContain("Du hast jetzt Zugang zu Starter kit.");
    expect(email?.html).toContain("Melde dich an, um loszulegen");
    // The badge is translated too, and still links to CourseLit.
    expect(email?.html).toMatch(/Bereitgestellt von <a href="[^"]+"[^>]*>CourseLit<\/a>/);
    expect(email?.text).toContain("Bereitgestellt von CourseLit: ");
    await runtime.close();
  });

  it("keeps school names and titles as plain text in translated emails", () => {
    const email = learnerCodeEmail("Ünï <b>{school}</b>", "123456", "fr");
    expect(email.subject).toBe("Connectez-vous à Ünï <b>{school}</b>");
    // Values are text, never ICU or markup: escaped in the HTML part.
    expect(email.html).toContain("Saisissez ce code pour vous connecter à Ünï &lt;b&gt;{school}&lt;/b&gt; :");
    expect(email.html).toContain('<html lang="fr">');
    expect(email.text).toContain("Le code expire dans 10 minutes.");
    // An unsupported or missing language is English.
    expect(learnerCodeEmail("School A", "123456", "hi").subject).toBe("Sign in to School A");
    expect(learnerCodeEmail("School A", "123456").subject).toBe("Sign in to School A");
  });

  it("delivers a lead magnet to the email a visitor enters", async () => {
    const { runtime, adminHeaders, productId, world, clock } = await setUp();
    const publicRequest = {
      method: "POST" as const,
      path: `/v1/public/${world.schoolA.publicId}/lead-magnets`,
      headers: {},
      body: { productId, email: "Visitor@Example.com" },
    };

    // Only products marked as lead magnets qualify.
    expect((await dispatch(runtime, publicRequest)).status).toBe(404);
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { leadMagnet: true },
    });

    const signedUp = await dispatch(runtime, publicRequest);
    expect(signedUp.status).toBe(200);
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "visitor@example.com"));
    const [membership] = await runtime.db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolAccountId, account!.id),
          eq(schema.learnerMemberships.entityId, productId),
        ),
      );
    expect(membership?.status).toBe("active");
    const emails = (await queuedEmails(runtime)).filter(
      (email) => email.to === "visitor@example.com",
    );
    expect(emails).toEqual([
      expect.objectContaining({
        to: "visitor@example.com",
        subject: "Thank you for signing up for Starter kit | School A",
      }),
    ]);
    expect(emails[0]!.html).toContain("Download now");

    // The platform sender delivers it, never the school's mailing team, so no
    // school quota can block it (docs/wip/plan-limits.md, section 6).
    const sent: Array<Record<string, unknown>> = [];
    for (let job = 0; job < 5; job += 1) {
      await processNextSystemEmailJob(runtime.db, clock, runtime.logger, async (message) => {
        sent.push(message as Record<string, unknown>);
        return "console";
      });
    }
    expect(sent.filter((message) => message.to === "visitor@example.com")).toEqual([
      expect.objectContaining({
        to: "visitor@example.com",
        subject: "Thank you for signing up for Starter kit | School A",
        stream: "transactional",
        fromName: "School A",
      }),
    ]);
    await runtime.close();
  });

  it("holds learner mail while the school is offline, and lets staff and sign-in mail out", async () => {
    const { runtime, clock, world } = await setUp();
    const mail = (key: string) => ({
      to: `${key}@example.com`,
      subject: key,
      html: "<p>Hi</p>",
      text: "Hi",
      idempotencyKey: key,
    });
    const schoolId = world.schoolA.id;
    // Queued while the school was on, delivered after it went offline.
    expect(await queueSchoolEmail(runtime.db, schoolId, mail("early"), clock)).toBe("queued");
    await runtime.db
      .update(schema.schools)
      .set({ status: "suspended" })
      .where(eq(schema.schools.id, schoolId));
    expect(await queueSchoolEmail(runtime.db, schoolId, mail("welcome"), clock)).toBe("skipped");
    expect(
      await queueSchoolEmail(runtime.db, schoolId, { ...mail("receipt"), aboutCharge: true }, clock),
    ).toBe("queued");
    expect(await queueSchoolEmails(runtime.db, schoolId, [mail("batch")], clock)).toEqual(["skipped"]);
    expect(await queueSchoolEmail(runtime.db, schoolId, mail("billing"), clock, "staff")).toBe("queued");
    expect(await queueSchoolEmail(runtime.db, schoolId, mail("code"), clock, "sign_in")).toBe("queued");
    const sent: unknown[] = [];
    for (let job = 0; job < 5; job += 1) {
      await processNextSystemEmailJob(runtime.db, clock, runtime.logger, async (message) => {
        sent.push(message.to);
        return "console";
      });
    }
    expect(sent.sort()).toEqual([
      "billing@example.com",
      "code@example.com",
      "receipt@example.com",
    ]);
    const [early] = (await runtime.db.select().from(schema.integrationOutboxJobs)).filter(
      (job) => (job.payload as { to?: string }).to === "early@example.com",
    );
    expect(early).toMatchObject({ status: "done", lastError: "school_offline" });
    await runtime.close();
  });

  it("alerts the team about new lead-magnet signups, once per person", async () => {
    const { runtime, adminHeaders, productId, world } = await setUp();
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { leadMagnet: true },
    });
    const signUp = (email: string) =>
      dispatch(runtime, {
        method: "POST",
        path: `/v1/public/${world.schoolA.publicId}/lead-magnets`,
        headers: {},
        body: { productId, email },
      });
    const ownerAlerts = async (type: string) =>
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
            eq(schema.schoolAccounts.email, world.owner.email),
            eq(schema.notifications.type, type),
          ),
        );
    const ownerEmails = async (subject: string) =>
      (await queuedEmails(runtime)).filter(
        (email) => email.to === world.owner.email && email.subject === subject,
      );

    // The school's first learner is celebrated.
    expect((await signUp("first@example.com")).status).toBe(200);
    expect(await ownerAlerts("first_learner")).toEqual([
      {
        title: "Your first learner: Starter kit",
        body: expect.stringContaining(
          "Congratulations on your first learner! first got Starter kit (Free).",
        ),
        href: `/products/${productId}/customers`,
      },
    ]);
    expect(await ownerAlerts("new_enrolment")).toHaveLength(0);
    expect(
      await ownerEmails("Your first learner: Starter kit | School A"),
    ).toHaveLength(1);

    // Anyone after them is a new download (an enrolment alert).
    expect((await signUp("second@example.com")).status).toBe(200);
    expect(await ownerAlerts("first_learner")).toHaveLength(1);
    expect(await ownerAlerts("new_enrolment")).toEqual([
      {
        title: "New download: Starter kit",
        body: "second got Starter kit for free.",
        href: `/products/${productId}/customers`,
      },
    ]);
    expect(await ownerEmails("New download: Starter kit | School A")).toHaveLength(1);

    // Signing up again for something they already have alerts nobody.
    expect((await signUp("second@example.com")).status).toBe(200);
    expect(await ownerAlerts("new_enrolment")).toHaveLength(1);
    expect(await ownerEmails("New download: Starter kit | School A")).toHaveLength(1);

    // With the preference off, the owner hears nothing.
    const off = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/notification-preferences/new_enrolment",
      headers: adminHeaders,
      body: { appEnabled: false, emailEnabled: false },
    });
    expect(off.status).toBe(200);
    expect((await signUp("third@example.com")).status).toBe(200);
    expect(await ownerAlerts("new_enrolment")).toHaveLength(1);
    expect(await ownerEmails("New download: Starter kit | School A")).toHaveLength(1);
    // The visitor still gets their download.
    expect(
      (await queuedEmails(runtime)).filter((email) => email.to === "third@example.com"),
    ).toHaveLength(1);
    await runtime.close();
  });

  it("emails notifications unless the recipient turned emails off", async () => {
    const { runtime, world, clock } = await setUp();
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.schoolId, world.schoolA.id))
      .limit(1);
    const target = { schoolId: world.schoolA.id, schoolAccountId: account!.id };
    const notification = {
      type: "community_reply",
      title: "New reply",
      body: "Someone replied to “Week 1”.",
      href: "/communities/com_1/posts/pst_1",
    };

    await createLearnerNotification(runtime.db, target, notification, clock);
    let emails = await queuedEmails(runtime);
    expect(emails).toEqual([
      expect.objectContaining({ to: account!.email, subject: "New reply | School A" }),
    ]);
    expect(emails[0]!.html).toContain("/communities/com_1/posts/pst_1");
    expect(emails[0]!.html).toContain("/dashboard/account/notifications");

    const now = clock.now();
    await runtime.db.insert(schema.learnerNotificationPreferences).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
      type: "community_reply",
      appEnabled: true,
      emailEnabled: false,
      createdAt: now,
      updatedAt: now,
    });
    await createLearnerNotification(runtime.db, target, notification, clock);
    emails = await queuedEmails(runtime);
    expect(emails).toHaveLength(1);
    await runtime.close();
  });

  it("lets team members turn notification emails on and off", async () => {
    const { runtime, adminHeaders } = await setUp();
    const listed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/notification-preferences",
      headers: adminHeaders,
    });
    expect(listed.status).toBe(200);
    // Every post, comment and reply shows in the app, but isn't emailed
    // until the team member asks for it; mentions and messages are.
    const items = (listed.body as { items: unknown[] }).items;
    for (const type of ["community_post_created", "community_comment", "community_reply"]) {
      expect(items).toContainEqual({ type, appEnabled: true, emailEnabled: false });
    }
    for (const type of ["community_mention", "community_direct_message", "new_sale"]) {
      expect(items).toContainEqual({ type, appEnabled: true, emailEnabled: true });
    }

    const updated = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/notification-preferences/community_post_created",
      headers: adminHeaders,
      body: { appEnabled: true, emailEnabled: true },
    });
    expect(updated.status).toBe(200);
    const relisted = await dispatch(runtime, {
      method: "GET",
      path: "/v1/notification-preferences",
      headers: adminHeaders,
    });
    expect((relisted.body as { items: unknown[] }).items).toContainEqual({
      type: "community_post_created",
      appEnabled: true,
      emailEnabled: true,
    });
    const off = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/notification-preferences/community_post_created",
      headers: adminHeaders,
      body: { appEnabled: true, emailEnabled: false },
    });
    expect(off.status).toBe(200);

    const invalid = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/notification-preferences/not_a_type",
      headers: adminHeaders,
      body: { appEnabled: true, emailEnabled: false },
    });
    expect(invalid.status).toBe(400);
    await runtime.close();
  });
});

describe("space post notifications", () => {
  it("emails staff and the space's followers, but not the author", async () => {
    const { runtime, adminHeaders, productId, world, clock } = await setUp();
    const learners = [];
    for (const email of ["author@example.com", "follower@example.com"]) {
      await dispatch(runtime, {
        method: "POST",
        path: "/v1/memberships",
        headers: adminHeaders,
        body: { productId, email, name: email },
      });
      const [account] = await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, email));
      learners.push(account!);
    }
    const [community] = await runtime.db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, world.schoolA.id));
    // Community spaces are only open while the community is launched.
    await runtime.db
      .update(schema.communities)
      .set({ enabled: true })
      .where(eq(schema.communities.id, community!.id));
    const [space] = await runtime.db
      .select()
      .from(schema.spaces)
      .where(eq(schema.spaces.schoolId, world.schoolA.id));
    const viewers: Parameters<typeof createLearnerSpacePost>[1][] = [];
    for (const account of learners) {
      const now = clock.now();
      await runtime.db.insert(schema.learnerMemberships).values({
        id: uuidv7(clock),
        publicId: `lrm_${account.id}`,
        schoolId: world.schoolA.id,
        schoolAccountId: account.id,
        entityType: "community",
        entityId: community!.publicId,
        status: "active",
        role: "post",
        isIncludedInPlan: false,
        createdAt: now,
        updatedAt: now,
      });
      viewers.push({
        kind: "learner" as const,
        schoolId: world.schoolA.id,
        schoolPublicId: world.schoolA.publicId,
        learnerId: account.id,
        learnerPublicId: account.publicId,
        authenticationMethod: "email" as const,
      });
    }
    expect(
      (await followSpace(runtime.db, viewers[1]!, space!.publicId, clock)).ok,
    ).toBe(true);
    await runtime.db
      .delete(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
    // Learners get the school's language; staff keep the English admin app's.
    await runtime.db
      .update(schema.schools)
      .set({ locale: "es" })
      .where(eq(schema.schools.id, world.schoolA.id));

    // New-post email is off by default, for followers and staff alike.
    const post = (title: string, content: string) =>
      createLearnerSpacePost(runtime.db, viewers[0]!, space!.publicId, { title, content }, clock);
    expect((await post("Quiet", "Nothing to email")).ok).toBe(true);
    await runQueuedNotificationFanouts(runtime.db, clock);
    expect(await queuedEmails(runtime)).toEqual([]);

    // Both ask for it.
    await updateLearnerNotificationPreference(
      runtime.db,
      { schoolId: world.schoolA.id, schoolAccountId: learners[1]!.id },
      "community_post_created",
      true,
      true,
      clock,
    );
    expect(
      (
        await dispatch(runtime, {
          method: "PATCH",
          path: "/v1/notification-preferences/community_post_created",
          headers: adminHeaders,
          body: { appEnabled: true, emailEnabled: true },
        })
      ).status,
    ).toBe(200);
    const posted = await post("Hello <b>all</b>", "<p>Hi</p> & welcome");
    expect(posted.ok).toBe(true);
    // Followers are notified from the worker's queue.
    await runQueuedNotificationFanouts(runtime.db, clock);
    const emails = await queuedEmails(runtime);
    const recipients = emails.map((email) => email.to).sort();
    expect(recipients).toContain("follower@example.com");
    expect(recipients).not.toContain("author@example.com");
    const followerEmail = emails.find((email) => email.to === "follower@example.com");
    // The post's title, its author and its opening words, escaped.
    expect(followerEmail?.subject).toBe(
      `Nueva publicación en ${space!.name}: Hello <b>all</b> | School A`,
    );
    expect(followerEmail?.html).toContain(
      `author@example.com publicó «Hello &lt;b&gt;all&lt;/b&gt;» en «${space!.name}».`,
    );
    expect(followerEmail?.html).toContain("&lt;p&gt;Hi&lt;/p&gt; &amp; welcome</blockquote>");
    expect(followerEmail?.html).not.toContain("<b>all</b>");
    expect(followerEmail?.text).toContain("> <p>Hi</p> & welcome");
    expect(followerEmail?.html).toContain('<html lang="es">');
    expect(followerEmail?.html).toContain("Ver notificación");
    // One click unsubscribes from new-post email only.
    expect(followerEmail?.headers?.["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click",
    );
    expect(followerEmail?.headers?.["List-Unsubscribe"]).toMatch(
      /^<https:\/\/[^>]+\/unsubscribe\/u1\.[^.]+\.community_post_created\.[^.>]+>$/,
    );
    expect(followerEmail?.html).toContain("Cancelar la suscripción a estos correos");
    // Staff get a link to the post on the school site, and no unsubscribe
    // token: they manage email in the admin app.
    const staffEmail = emails.find((email) => email.to !== "follower@example.com");
    expect(staffEmail?.subject).toBe("New space post | School A");
    expect(staffEmail?.html).toContain("View notification");
    expect(staffEmail?.html).toContain(`/dashboard/s/${space!.publicId}/`);
    expect(staffEmail?.html).toContain("/settings/notifications");
    expect(staffEmail?.headers).toBeUndefined();
    await runtime.close();
  });
});
