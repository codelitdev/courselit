/*
 * The school site's service worker: the installed app's push notifications,
 * opening the right page when one is tapped, and a page to show when a
 * navigation fails offline. It caches nothing else: pages are per learner and
 * must stay fresh.
 *
 * Push payloads come from the API (apps/api/src/learner-push.ts):
 * { id, type, title, body, href }.
 */

const OFFLINE_CACHE = "courselit-offline-v1";
const OFFLINE_URL = "/pwa-offline";
const ICON_URL = "/pwa-icon/192";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(OFFLINE_CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      // Pages load in parallel with the worker starting up, so having a
      // worker never slows a navigation down.
      self.registration.navigationPreload?.enable().catch(() => undefined),
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key.startsWith("courselit-") && key !== OFFLINE_CACHE)
              .map((key) => caches.delete(key)),
          ),
        ),
    ]).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  event.respondWith(
    (async () => (await event.preloadResponse) || fetch(request))().catch(async () => {
      const cached = await caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE });
      return (
        cached ??
        new Response("You are offline.", {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      );
    }),
  );
});

/** Only paths on this site: a payload must never send the learner elsewhere. */
function sitePath(href) {
  if (typeof href !== "string" || !href) return "/dashboard/notifications";
  try {
    const url = new URL(href, self.location.origin);
    if (url.origin !== self.location.origin) return "/dashboard/notifications";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/dashboard/notifications";
  }
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof payload.title === "string" && payload.title ? payload.title : "";
  const body = typeof payload.body === "string" ? payload.body : "";
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title || body || self.location.host, {
        body: title ? body : undefined,
        icon: ICON_URL,
        tag: typeof payload.id === "string" ? payload.id : undefined,
        data: { href: sitePath(payload.href), id: payload.id },
      }),
      // A dot on the installed app's icon until the learner opens it.
      self.navigator.setAppBadge
        ? self.navigator.setAppBadge().catch(() => undefined)
        : null,
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(sitePath(event.notification.data?.href), self.location.origin)
    .href;
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (windows) => {
        const open = windows.find(
          (client) => new URL(client.url).origin === self.location.origin,
        );
        if (open) {
          await open.focus();
          if ("navigate" in open) return open.navigate(target).catch(() => undefined);
          return undefined;
        }
        return self.clients.openWindow(target);
      }),
  );
});

/** Browsers rotate subscriptions now and then; keep the server's copy current. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const previous = event.oldSubscription;
      const options = previous ? previous.options : null;
      const next =
        event.newSubscription ||
        (options ? await self.registration.pushManager.subscribe(options) : null);
      if (previous) {
        await fetch("/api/v1/learner/push-subscriptions/remove", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: previous.endpoint }),
        }).catch(() => undefined);
      }
      if (next) {
        await fetch("/api/v1/learner/push-subscriptions", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(next.toJSON()),
        }).catch(() => undefined);
      }
    })(),
  );
});
