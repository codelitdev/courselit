"use client";

import { DIRECT_MESSAGE_UNREAD_POLL_MS } from "@courselit/api-contract/direct-messages";
import { useEffect, useState } from "react";
import { UNREAD_MESSAGES_PATH } from "@/lib/direct-messages";
import { LEARNER_ACCESS_CHANGED } from "@/lib/learner-access-events";
import { requestJson } from "@/lib/request-json";

/** Whether direct messages are open to the learner, and how many conversations are unread. */
export type UnreadMessages = { enabled: boolean; unread: number };

// One poll per page, shared by the sidebar and the Messages pages. It only
// runs while something on the dashboard listens, and pauses in hidden tabs.
let state: UnreadMessages | null = null;
let inFlight: Promise<void> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<(value: UnreadMessages | null) => void>();

function publish() {
  for (const listener of listeners) listener(state);
}

/** Asks the API again now, e.g. after reading or sending a message. */
export function refreshLearnerUnreadMessages(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = requestJson<UnreadMessages>(UNREAD_MESSAGES_PATH)
    .then((body) => {
      state = body;
      publish();
    })
    .catch(() => {
      // Keep the last answer; the next poll tries again.
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function onVisible() {
  if (document.visibilityState === "visible") void refreshLearnerUnreadMessages();
}

function onAccessChanged() {
  void refreshLearnerUnreadMessages();
}

function startPolling() {
  if (timer) return;
  timer = setInterval(() => {
    if (document.visibilityState === "visible") void refreshLearnerUnreadMessages();
  }, DIRECT_MESSAGE_UNREAD_POLL_MS);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener(LEARNER_ACCESS_CHANGED, onAccessChanged);
}

function stopPolling() {
  if (timer) clearInterval(timer);
  timer = null;
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener(LEARNER_ACCESS_CHANGED, onAccessChanged);
}

/**
 * The learner's unread direct messages, polled while mounted. Null until the
 * first answer arrives.
 */
export function useLearnerUnreadMessages(enabled = true): UnreadMessages | null {
  const [value, setValue] = useState<UnreadMessages | null>(state);
  useEffect(() => {
    if (!enabled) return;
    listeners.add(setValue);
    if (listeners.size === 1) startPolling();
    if (state) setValue(state);
    void refreshLearnerUnreadMessages();
    return () => {
      listeners.delete(setValue);
      if (listeners.size === 0) stopPolling();
    };
  }, [enabled]);
  return enabled ? value : null;
}
