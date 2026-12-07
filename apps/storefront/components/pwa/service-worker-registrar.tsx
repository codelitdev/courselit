"use client";

import { useEffect } from "react";
import { captureInstallPrompt } from "@/lib/pwa-client";

/**
 * Registers the service worker (public/sw.js) once the page has loaded, so it
 * never competes with the page itself, and keeps the browser's install offer
 * for the dashboard's install button. Renders nothing.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    captureInstallPrompt();
    if (!("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .catch(() => undefined);
    };
    const whenIdle = () => {
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(register, { timeout: 5000 });
      } else {
        setTimeout(register, 2000);
      }
    };
    if (document.readyState === "complete") whenIdle();
    else window.addEventListener("load", whenIdle, { once: true });

    // Opening the app clears the dot a push put on its icon.
    const clearBadge = () => {
      if (document.visibilityState !== "visible") return;
      (navigator as Navigator & { clearAppBadge?: () => Promise<void> })
        .clearAppBadge?.()
        .catch(() => undefined);
    };
    clearBadge();
    document.addEventListener("visibilitychange", clearBadge);
    return () => document.removeEventListener("visibilitychange", clearBadge);
  }, []);
  return null;
}
