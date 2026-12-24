import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import { and, asc, eq, inArray } from "drizzle-orm";
import webPush from "web-push";
import * as schema from "./db/schema/index.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

/**
 * Web Push for learners: the storefront's installed app (or any browser tab
 * that allowed notifications) gets a system notification whenever a learner
 * notification is created. Off unless the VAPID keys are configured.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type LearnerPushTarget = { schoolId: string; learnerId: string };

export type PushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

/** Subscriptions kept per learner; the oldest go first. */
export const MAX_PUSH_SUBSCRIPTIONS_PER_LEARNER = 10;
/** Push requests in flight at once, across every school. */
const MAX_CONCURRENT_PUSHES = 16;
/** How long a push service keeps an undelivered notification, in seconds. */
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const MAX_BODY_LENGTH = 500;

/**
 * The push services browsers hand out endpoints for. The API posts to the
 * endpoint a learner gives it, so anything else is refused (it would let a
 * learner make the API call arbitrary URLs).
 */
const PUSH_SERVICE_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge on Android, Samsung Internet, Opera
  "android.googleapis.com",
  "push.services.mozilla.com", // Firefox
  "notify.windows.com", // Edge on Windows
  "push.apple.com", // Safari
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return (
    PUSH_SERVICE_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    ) ||
    // Chrome's newer FCM shards, e.g. jmt17.google.com.
    /^jmt\d+\.google\.com$/.test(host)
  );
}

type VapidConfig = { publicKey: string; privateKey: string; subject: string };

function vapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const publicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const subject = env.WEB_PUSH_VAPID_SUBJECT?.trim() || "mailto:support@courselit.app";
  return { publicKey, privateKey, subject };
}

export function getLearnerPushConfig(env: NodeJS.ProcessEnv = process.env): {
  enabled: boolean;
  publicKey: string | null;
} {
  const config = vapidConfig(env);
  return { enabled: Boolean(config), publicKey: config?.publicKey ?? null };
}

export async function saveLearnerPushSubscription(
  db: AppDb,
  target: LearnerPushTarget,
  input: PushSubscriptionInput & { userAgent?: string | null },
  clock: Clock,
): Promise<Result<{ subscribed: true }>> {
  // Push is off on this server: there is nothing to subscribe to.
  if (!vapidConfig()) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  if (!isAllowedPushEndpoint(input.endpoint)) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const now = clock.now();
  // A browser has one endpoint; if another learner of this school signed in
  // on it, the endpoint moves to them.
  await db
    .insert(schema.learnerPushSubscriptions)
    .values({
      id: uuidv7(clock),
      schoolId: target.schoolId,
      schoolAccountId: target.learnerId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        schema.learnerPushSubscriptions.schoolId,
        schema.learnerPushSubscriptions.endpoint,
      ],
      set: {
        schoolAccountId: target.learnerId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        updatedAt: now,
      },
    });

  const rows = await db
    .select({ id: schema.learnerPushSubscriptions.id })
    .from(schema.learnerPushSubscriptions)
    .where(
      and(
        eq(schema.learnerPushSubscriptions.schoolId, target.schoolId),
        eq(schema.learnerPushSubscriptions.schoolAccountId, target.learnerId),
      ),
    )
    .orderBy(asc(schema.learnerPushSubscriptions.updatedAt));
  const excess = rows.slice(
    0,
    Math.max(0, rows.length - MAX_PUSH_SUBSCRIPTIONS_PER_LEARNER),
  );
  if (excess.length > 0) {
    await db.delete(schema.learnerPushSubscriptions).where(
      inArray(
        schema.learnerPushSubscriptions.id,
        excess.map((row) => row.id),
      ),
    );
  }
  return { ok: true, value: { subscribed: true } };
}

export async function deleteLearnerPushSubscription(
  db: AppDb,
  target: LearnerPushTarget,
  endpoint: string,
): Promise<{ subscribed: false }> {
  await db
    .delete(schema.learnerPushSubscriptions)
    .where(
      and(
        eq(schema.learnerPushSubscriptions.schoolId, target.schoolId),
        eq(schema.learnerPushSubscriptions.schoolAccountId, target.learnerId),
        eq(schema.learnerPushSubscriptions.endpoint, endpoint),
      ),
    );
  return { subscribed: false };
}

/** What the storefront's service worker receives (see public/sw.js). */
export type LearnerPushPayload = {
  id: string;
  type: string;
  title: string;
  body: string;
  href: string | null;
};

type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  config: VapidConfig,
) => Promise<void>;

const sendWithWebPush: PushSender = async (subscription, payload, config) => {
  await webPush.sendNotification(subscription, payload, {
    vapidDetails: config,
    TTL: PUSH_TTL_SECONDS,
    urgency: "normal",
  });
};

let sender: PushSender = sendWithWebPush;

/** Tests swap the network call out. Returns a function that restores it. */
export function setPushSenderForTests(next: PushSender): () => void {
  sender = next;
  return () => {
    sender = sendWithWebPush;
  };
}

let inFlight = 0;
const waiting: Array<() => void> = [];

async function throttled<T>(task: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_CONCURRENT_PUSHES) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  inFlight += 1;
  try {
    return await task();
  } finally {
    inFlight -= 1;
    waiting.shift()?.();
  }
}

function statusCodeOf(error: unknown): number | null {
  if (error && typeof error === "object" && "statusCode" in error) {
    const code = (error as { statusCode: unknown }).statusCode;
    return typeof code === "number" ? code : null;
  }
  return null;
}

/**
 * Sends the notification to each of the learner's devices. Subscriptions the
 * push service says are gone (404, 410) are removed. Never throws: a push
 * that fails must not fail what created the notification.
 */
export async function pushLearnerNotification(
  db: AppDb,
  target: { schoolId: string; schoolAccountId: string },
  notification: LearnerPushPayload,
): Promise<{ sent: number; removed: number }> {
  const config = vapidConfig();
  if (!config) return { sent: 0, removed: 0 };
  try {
    const subscriptions = await db
      .select({
        id: schema.learnerPushSubscriptions.id,
        endpoint: schema.learnerPushSubscriptions.endpoint,
        p256dh: schema.learnerPushSubscriptions.p256dh,
        auth: schema.learnerPushSubscriptions.auth,
      })
      .from(schema.learnerPushSubscriptions)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.learnerPushSubscriptions.schoolAccountId),
      )
      .where(
        and(
          eq(schema.learnerPushSubscriptions.schoolId, target.schoolId),
          eq(schema.learnerPushSubscriptions.schoolAccountId, target.schoolAccountId),
          // A deactivated account hears nothing until it is restored.
          eq(schema.schoolAccounts.status, "active"),
        ),
      );
    if (subscriptions.length === 0) return { sent: 0, removed: 0 };

    const payload = JSON.stringify({
      ...notification,
      body:
        notification.body.length > MAX_BODY_LENGTH
          ? `${notification.body.slice(0, MAX_BODY_LENGTH - 1)}…`
          : notification.body,
    } satisfies LearnerPushPayload);
    const gone: string[] = [];
    let sent = 0;
    await Promise.all(
      subscriptions.map((subscription) =>
        throttled(async () => {
          if (!isAllowedPushEndpoint(subscription.endpoint)) {
            gone.push(subscription.id);
            return;
          }
          try {
            await sender(
              {
                endpoint: subscription.endpoint,
                keys: { p256dh: subscription.p256dh, auth: subscription.auth },
              },
              payload,
              config,
            );
            sent += 1;
          } catch (error) {
            const status = statusCodeOf(error);
            if (status === 404 || status === 410) {
              gone.push(subscription.id);
            } else {
              reportError(error, "learner-push.send", {
                schoolId: target.schoolId,
                status,
              });
            }
          }
        }),
      ),
    );
    if (gone.length > 0) {
      await db
        .delete(schema.learnerPushSubscriptions)
        .where(inArray(schema.learnerPushSubscriptions.id, gone));
    }
    return { sent, removed: gone.length };
  } catch (error) {
    reportError(error, "learner-push.deliver", { schoolId: target.schoolId });
    return { sent: 0, removed: 0 };
  }
}
