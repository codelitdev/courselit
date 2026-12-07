import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  isAllowedPushEndpoint,
  MAX_PUSH_SUBSCRIPTIONS_PER_LEARNER,
  pushLearnerNotification,
  setPushSenderForTests,
} from "./learner-push.js";
import { createLearnerNotification } from "./notifications.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

const ENV_KEYS = [
  "WEB_PUSH_VAPID_PUBLIC_KEY",
  "WEB_PUSH_VAPID_PRIVATE_KEY",
  "WEB_PUSH_VAPID_SUBJECT",
] as const;
const savedEnv: Record<string, string | undefined> = {};

function endpoint(id: string) {
  return `https://fcm.googleapis.com/fcm/send/${id}`;
}
const keys = { p256dh: "BPublicKeyOfTheBrowser", auth: "authSecret" };

function movableClock(start: string): Clock & { advance(ms: number): void } {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

async function waitFor(check: () => Promise<boolean> | boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await Bun.sleep(5);
  }
  throw new Error("wait_for_timed_out");
}

async function setup() {
  const clock = movableClock("2026-03-01T00:00:00.000Z");
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const signUp = async (email: string, schoolPublicId = world.schoolA.publicId) => {
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": schoolPublicId },
      body: {
        schoolId: schoolPublicId,
        email,
        password: "learner-password-1",
        name: email,
      },
    });
    expect(signedUp.status).toBe(201);
    const cookie = signedUp.headers?.["Set-Cookie"]?.split(";", 1)[0] ?? "";
    const [account] = await runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, email))
      .limit(1);
    return { cookie, accountId: account!.id, schoolPublicId };
  };
  const call = (
    learner: { cookie: string; schoolPublicId: string },
    method: string,
    path: string,
    body?: unknown,
  ) =>
    dispatch(runtime, {
      method,
      path,
      headers: {
        cookie: learner.cookie,
        "x-school-id": learner.schoolPublicId,
        "user-agent": "Test Browser",
      },
      body,
    });
  return { clock, runtime, world, signUp, call };
}

describe("learner push notifications", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY = "test-public-key";
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY = "test-private-key";
    process.env.WEB_PUSH_VAPID_SUBJECT = "mailto:push@example.com";
  });
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("only accepts endpoints of the browsers' push services", () => {
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(
      isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"),
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(
      isAllowedPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=a"),
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://jmt17.google.com/fcm/send/abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://mail.google.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(isAllowedPushEndpoint("https://evilpush.apple.com.example.com/x")).toBe(
      false,
    );
    expect(isAllowedPushEndpoint("https://169.254.169.254/latest")).toBe(false);
    expect(isAllowedPushEndpoint("not a url")).toBe(false);
  });

  it("reports whether push is configured and the key to subscribe with", async () => {
    const { runtime, signUp, call } = await setup();
    const learner = await signUp("push-config@example.com");
    const enabled = await call(learner, "GET", "/v1/learner/push-subscriptions/config");
    expect(enabled.status).toBe(200);
    expect(enabled.body).toEqual({ enabled: true, publicKey: "test-public-key" });

    delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
    const disabled = await call(
      learner,
      "GET",
      "/v1/learner/push-subscriptions/config",
    );
    expect(disabled.body).toEqual({ enabled: false, publicKey: null });
    const refused = await call(learner, "POST", "/v1/learner/push-subscriptions", {
      endpoint: endpoint("off"),
      keys,
    });
    expect(refused.status).toBe(404);

    const anonymous = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/push-subscriptions/config",
      headers: { "x-school-id": learner.schoolPublicId },
    });
    expect(anonymous.status).toBe(401);
    await runtime.close();
  });

  it("subscribes, moves a shared browser to the learner who signed in, and unsubscribes", async () => {
    const { runtime, signUp, call } = await setup();
    const first = await signUp("push-first@example.com");
    const second = await signUp("push-second@example.com");

    const refused = await call(first, "POST", "/v1/learner/push-subscriptions", {
      endpoint: "https://internal.example.com/hook",
      keys,
    });
    expect(refused.status).toBe(400);

    const created = await call(first, "POST", "/v1/learner/push-subscriptions", {
      endpoint: endpoint("shared"),
      keys,
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ subscribed: true });

    // Same browser, another learner signs in and subscribes.
    const moved = await call(second, "POST", "/v1/learner/push-subscriptions", {
      endpoint: endpoint("shared"),
      keys,
    });
    expect(moved.status).toBe(201);
    const rows = await runtime.db.select().from(schema.learnerPushSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      schoolAccountId: second.accountId,
      userAgent: "Test Browser",
    });

    // The first learner can no longer remove it.
    await call(first, "POST", "/v1/learner/push-subscriptions/remove", {
      endpoint: endpoint("shared"),
    });
    expect(
      await runtime.db.select().from(schema.learnerPushSubscriptions),
    ).toHaveLength(1);

    const removed = await call(
      second,
      "POST",
      "/v1/learner/push-subscriptions/remove",
      {
        endpoint: endpoint("shared"),
      },
    );
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ subscribed: false });
    expect(
      await runtime.db.select().from(schema.learnerPushSubscriptions),
    ).toHaveLength(0);
    await runtime.close();
  });

  it("keeps only the newest subscriptions of a learner", async () => {
    const { runtime, signUp, call, clock } = await setup();
    const learner = await signUp("push-many@example.com");
    for (let index = 0; index < MAX_PUSH_SUBSCRIPTIONS_PER_LEARNER + 2; index += 1) {
      clock.advance(1000);
      const created = await call(learner, "POST", "/v1/learner/push-subscriptions", {
        endpoint: endpoint(`device-${index}`),
        keys,
      });
      expect(created.status).toBe(201);
    }
    const rows = await runtime.db.select().from(schema.learnerPushSubscriptions);
    expect(rows).toHaveLength(MAX_PUSH_SUBSCRIPTIONS_PER_LEARNER);
    expect(rows.map((row) => row.endpoint)).not.toContain(endpoint("device-0"));
    expect(rows.map((row) => row.endpoint)).not.toContain(endpoint("device-1"));
    await runtime.close();
  });

  it("pushes new notifications to the learner's devices and drops expired ones", async () => {
    const { runtime, world, signUp, call, clock } = await setup();
    const learner = await signUp("push-deliver@example.com");
    const other = await signUp("push-other@example.com");
    for (const [owner, id] of [
      [learner, "live"],
      [learner, "expired"],
      [other, "someone-else"],
    ] as const) {
      await call(owner, "POST", "/v1/learner/push-subscriptions", {
        endpoint: endpoint(id),
        keys,
      });
    }

    const sent: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
    const restore = setPushSenderForTests(async (subscription, payload) => {
      if (subscription.endpoint === endpoint("expired")) {
        throw Object.assign(new Error("Gone"), { statusCode: 410 });
      }
      sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
    });
    try {
      const notification = await createLearnerNotification(
        runtime.db,
        { schoolId: world.schoolA.id, schoolAccountId: learner.accountId },
        {
          type: "community_membership_granted",
          title: "Community membership approved",
          body: "Your membership was approved.",
          href: "/dashboard",
        },
        clock,
      );
      // Delivery runs in the background; wait until the expired one is gone.
      const endpoints = async () =>
        (
          await runtime.db
            .select({ endpoint: schema.learnerPushSubscriptions.endpoint })
            .from(schema.learnerPushSubscriptions)
        )
          .map((row) => row.endpoint)
          .sort();
      await waitFor(async () => (await endpoints()).length === 2);
      expect(await endpoints()).toEqual(
        [endpoint("live"), endpoint("someone-else")].sort(),
      );
      expect(sent).toEqual([
        {
          endpoint: endpoint("live"),
          payload: {
            id: notification!.id,
            type: "community_membership_granted",
            title: "Community membership approved",
            body: "Your membership was approved.",
            href: "/dashboard",
          },
        },
      ]);

      const direct = await pushLearnerNotification(
        runtime.db,
        { schoolId: world.schoolA.id, schoolAccountId: learner.accountId },
        {
          id: "ntf_x",
          type: "community_reply",
          title: "T",
          body: "x".repeat(900),
          href: null,
        },
      );
      expect(direct).toEqual({ sent: 1, removed: 0 });
      expect((sent[1]!.payload.body as string).length).toBe(500);

      // Turning the in-app channel off stops push too.
      await call(
        learner,
        "PATCH",
        "/v1/learner/notification-preferences/community_reply",
        {
          appEnabled: false,
          emailEnabled: false,
        },
      );
      sent.length = 0;
      await createLearnerNotification(
        runtime.db,
        { schoolId: world.schoolA.id, schoolAccountId: learner.accountId },
        { type: "community_reply", title: "New reply", body: "Someone replied." },
        clock,
      );
      await Bun.sleep(10);
      expect(sent).toHaveLength(0);
    } finally {
      restore();
      await runtime.close();
    }
  });
});
