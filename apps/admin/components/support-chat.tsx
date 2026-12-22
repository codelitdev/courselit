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
const LOADER_MARKER = "data-support-chat";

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

function asText(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number"
    ? String(value).slice(0, 2_000)
    : undefined;
}

type SupportChatContextValue = {
  /** Whether CourseLit's team can be reached by chat (hosted product only). */
  enabled: boolean;
  /** Opens the chat, optionally with the error the team member saw attached. */
  contactSupport: (error?: SupportError) => Promise<void>;
};

export const SupportChatContext = createContext<SupportChatContextValue>({
  enabled: false,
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
        chatGlobal().push("open", { token: result.body.token });
      } catch {
        toast(SUPPORT_UNAVAILABLE_TITLE, {
          description: SUPPORT_UNAVAILABLE_DESCRIPTION,
        });
      }
    },
    [schoolId],
  );

  useEffect(() => {
    if (!enabled) return;
    const original: ErrorToast = toast.error;
    const withSupport: ErrorToast = (message, data) => {
      // A toast with its own action keeps it.
      if (data?.action) return original(message, data);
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

  const value = useMemo(() => ({ enabled, contactSupport }), [contactSupport, enabled]);

  return (
    <SupportChatContext.Provider value={value}>{children}</SupportChatContext.Provider>
  );
}
