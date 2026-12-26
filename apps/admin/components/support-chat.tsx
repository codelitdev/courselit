"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { schoolRequest } from "@/lib/school-api";

export const SUPPORT_CONTACT_BUTTON = "Contact support";
const SUPPORT_UNAVAILABLE_TITLE = "Couldn't reach support";
const SUPPORT_UNAVAILABLE_DESCRIPTION = "Please try again in a moment.";
const SUPPORT_OPENING_TITLE = "Opening the chat…";
const LOADER_MARKER = "data-support-chat";
/** The chat shows itself after this long even if it never says it is ready. */
const CHAT_READY_TIMEOUT_MS = 8_000;

export type SupportChatSettings = {
  enabled: boolean;
  teamId: string | null;
  loaderUrl: string | null;
};

export type SupportError = { title?: string; message?: string };

type ChatCommand = [string, unknown?];
type ChatGlobal = {
  q?: ChatCommand[];
  push: (...command: ChatCommand) => void;
};

/** The chat loader's global, stubbed with a queue until the loader arrives. */
function chatGlobal(): ChatGlobal {
  const w = window as unknown as { FrontLit?: ChatGlobal };
  if (!w.FrontLit) {
    const stub: ChatGlobal = {
      q: [],
      push(...command) {
        stub.q!.push(command);
      },
    };
    w.FrontLit = stub;
  }
  return w.FrontLit;
}

/** Loads the chat once, with no launcher: it opens only from "Contact support". */
export function loadSupportChat(settings: SupportChatSettings) {
  if (!settings.enabled || !settings.teamId || !settings.loaderUrl) return;
  if (document.querySelector(`script[${LOADER_MARKER}]`)) return;
  chatGlobal().push("init", { teamId: settings.teamId, launcher: false });
  const script = document.createElement("script");
  script.async = true;
  script.src = settings.loaderUrl;
  script.setAttribute(LOADER_MARKER, "");
  document.head.appendChild(script);
}

/**
 * Resolves once the chat opened with `token` has drawn its first screen, or
 * after a timeout: the chat takes a few seconds to load, and until then the
 * page shows that it is on its way.
 */
function waitForChatReady(token: string): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve();
    };
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type !== "frontlit:ready") return;
      const frame = [...document.querySelectorAll("iframe")].find(
        (candidate) => candidate.dataset.token === token,
      );
      if (frame && event.source === frame.contentWindow) done();
    };
    const timer = setTimeout(done, CHAT_READY_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
  });
}

function asText(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number"
    ? String(value).slice(0, 2_000)
    : undefined;
}

type SupportChatContextValue = {
  /** Whether CourseLit's team can be reached by chat (hosted product only). */
  enabled: boolean;
  /** The chat is being started and is not on screen yet. */
  starting: boolean;
  /** Opens the chat, optionally with the error the team member saw attached.
   * Resolves once the chat is on screen (or could not be started). */
  contactSupport: (error?: SupportError) => Promise<void>;
};

export const SupportChatContext = createContext<SupportChatContextValue>({
  enabled: false,
  starting: false,
  contactSupport: async () => {},
});

export function useSupportChat() {
  return useContext(SupportChatContext);
}

type ErrorToast = typeof toast.error;

/**
 * Loads CourseLit's support chat for the selected school when the hosted
 * product has one, and gives every error toast a "Contact support" button
 * that opens the chat with the error attached.
 */
export function SupportChatProvider({
  schoolId,
  children,
}: {
  schoolId: string | null;
  children: ReactNode;
}) {
  const [settings, setSettings] = useState<SupportChatSettings | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    setSettings(null);
    if (!schoolId) return;
    let active = true;
    void schoolRequest<SupportChatSettings>(schoolId, "/api/v1/support/chat")
      .then((result) => {
        if (active && result.ok && result.body) setSettings(result.body);
      })
      .catch(() => {
        // Without the chat, the Support page shows the community channels.
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  const enabled = settings?.enabled === true;

  useEffect(() => {
    if (settings?.enabled) loadSupportChat(settings);
  }, [settings]);

  const contactSupport = useCallback(
    async (error?: SupportError) => {
      if (!schoolId) return;
      setStarting(true);
      // From an error toast there is no button left to show progress on.
      const progress = error ? toast.loading(SUPPORT_OPENING_TITLE) : undefined;
      try {
        const result = await schoolRequest<{ token?: string }>(
          schoolId,
          "/api/v1/support/sessions",
          {
            method: "POST",
            body: {
              page: `${window.location.pathname}${window.location.search}`.slice(
                0,
                2_000,
              ),
              ...(error ? { error } : {}),
            },
          },
        );
        if (!result.ok || !result.body?.token)
          throw new Error("support_session_failed");
        const token = result.body.token;
        const ready = waitForChatReady(token);
        chatGlobal().push("open", { token });
        await ready;
      } catch {
        toast(SUPPORT_UNAVAILABLE_TITLE, {
          description: SUPPORT_UNAVAILABLE_DESCRIPTION,
        });
      } finally {
        if (progress !== undefined) toast.dismiss(progress);
        setStarting(false);
      }
    },
    [schoolId],
  );

  useEffect(() => {
    if (!enabled) return;
    const original: ErrorToast = toast.error;
    const withSupport: ErrorToast = (message, data) => {
      // A toast with its own action keeps it, and one that sets the action to
      // undefined (a mistake the team member can fix) gets no button.
      if (data && "action" in data) return original(message, data);
      const error = {
        title: asText(message),
        message: asText(data?.description),
      };
      return original(message, {
        ...data,
        action: {
          label: SUPPORT_CONTACT_BUTTON,
          onClick: () => void contactSupport(error),
        },
      });
    };
    toast.error = withSupport;
    return () => {
      if (toast.error === withSupport) toast.error = original;
    };
  }, [contactSupport, enabled]);

  const value = useMemo(
    () => ({ enabled, starting, contactSupport }),
    [contactSupport, enabled, starting],
  );

  return (
    <SupportChatContext.Provider value={value}>{children}</SupportChatContext.Provider>
  );
}
