import { useEffect, useState, useSyncExternalStore } from "react";
import { requestJson } from "./request-json";

/**
 * Browser side of the school's installable app: the install prompt and push
 * notifications on this device. The service worker is public/sw.js.
 */

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferredInstall: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<() => void>();

function notifyInstall() {
  for (const listener of installListeners) listener();
}

/** Called once from the service worker registrar, as early as possible: the
 * browser offers installing once per page load, often before the dashboard
 * has rendered. */
let capturing = false;

export function captureInstallPrompt() {
  if (capturing) return;
  capturing = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstall = event as BeforeInstallPromptEvent;
    notifyInstall();
  });
  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    notifyInstall();
  });
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** iPhone and iPad (iPadOS reports itself as a Mac with touch). */
export function isAppleMobile(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return (
    /iPhone|iPad|iPod/.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  );
}

export type InstallState =
  /** Installed, or running as the app already. */
  | "installed"
  /** The browser can show its install dialog. */
  | "prompt"
  /** Safari on iOS: only by hand, from the Share menu. */
  | "ios"
  | "unavailable";

function installState(): InstallState {
  if (isStandalone()) return "installed";
  if (deferredInstall) return "prompt";
  if (isAppleMobile()) return "ios";
  return "unavailable";
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(
    (listener) => {
      installListeners.add(listener);
      return () => installListeners.delete(listener);
    },
    installState,
    () => "unavailable",
  );
}

/** Shows the browser's install dialog. True when the learner installed. */
export async function promptInstall(): Promise<boolean> {
  const event = deferredInstall;
  if (!event) return false;
  deferredInstall = null;
  await event.prompt();
  const { outcome } = await event.userChoice;
  notifyInstall();
  return outcome === "accepted";
}

export type PushState =
  | "loading"
  /** No push in this browser, or none configured on the server. */
  | "unsupported"
  /** iOS: push only works in the app added to the Home Screen. */
  | "needs-install"
  | "denied"
  | "off"
  | "on";

function pushCapable(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

let configRequest: Promise<{ enabled: boolean; publicKey: string | null }> | null =
  null;

function pushConfig() {
  configRequest ??= requestJson<{ enabled: boolean; publicKey: string | null }>(
    "/api/v1/learner/push-subscriptions/config",
  ).catch((error) => {
    configRequest = null;
    throw error;
  });
  return configRequest;
}

function applicationServerKey(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64Url}${"=".repeat((4 - (base64Url.length % 4)) % 4)}`
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1)
    bytes[index] = raw.charCodeAt(index);
  return bytes;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  return existing ?? navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

async function saveSubscription(subscription: PushSubscription) {
  await requestJson("/api/v1/learner/push-subscriptions", {
    method: "POST",
    body: JSON.stringify(subscription.toJSON()),
  });
}

async function readPushState(): Promise<PushState> {
  if (!pushCapable()) {
    return isAppleMobile() && !isStandalone() ? "needs-install" : "unsupported";
  }
  const config = await pushConfig();
  if (!config.enabled || !config.publicKey) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const subscription = await (await registration()).pushManager.getSubscription();
  return subscription && Notification.permission === "granted" ? "on" : "off";
}

const SYNCED_KEY = "courselit:push-synced";

/**
 * Push on this device for the signed-in learner. While it is on, the
 * subscription is sent to the server once a session, so a browser that
 * another learner of the school used before notifies whoever is signed in.
 */
export function usePushNotifications(enabled: boolean) {
  const [state, setState] = useState<PushState>("loading");

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    readPushState()
      .then(async (next) => {
        if (!active) return;
        setState(next);
        if (next !== "on") return;
        let synced = false;
        try {
          synced = window.sessionStorage.getItem(SYNCED_KEY) === "1";
        } catch {}
        if (synced) return;
        const subscription = await (await registration()).pushManager.getSubscription();
        if (subscription) await saveSubscription(subscription);
        try {
          window.sessionStorage.setItem(SYNCED_KEY, "1");
        } catch {}
      })
      .catch(() => {
        if (active)
          setState((current) => (current === "loading" ? "unsupported" : current));
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  async function turnOn(): Promise<PushState> {
    const config = await pushConfig();
    if (!config.publicKey) {
      setState("unsupported");
      return "unsupported";
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      const next = permission === "denied" ? "denied" : "off";
      setState(next);
      return next;
    }
    const pushManager = (await registration()).pushManager;
    const subscription =
      (await pushManager.getSubscription()) ??
      (await pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(config.publicKey),
      }));
    await saveSubscription(subscription);
    setState("on");
    return "on";
  }

  async function turnOff(): Promise<PushState> {
    await unsubscribeThisDevice();
    setState("off");
    return "off";
  }

  return { state, turnOn, turnOff };
}

/** Stops push to this browser, for the server and the browser alike. */
export async function unsubscribeThisDevice(): Promise<void> {
  if (!pushCapable()) return;
  const existing = await navigator.serviceWorker.getRegistration("/");
  const subscription = await existing?.pushManager.getSubscription();
  if (!subscription) return;
  await requestJson("/api/v1/learner/push-subscriptions/remove", {
    method: "POST",
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => undefined);
  await subscription.unsubscribe().catch(() => false);
  try {
    window.sessionStorage.removeItem(SYNCED_KEY);
  } catch {}
}
