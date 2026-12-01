"use client";

import { ReactNode, useCallback, useEffect } from "react";
import { usePathname } from "next/navigation";
import {
    ToastAction,
    useToast,
    type ToasterToast,
} from "@courselit/components-library";
import type {
    SupportChatConfig,
    SupportSessionRequest,
} from "@courselit/common-models";
import {
    SUPPORT_CONTACT_BUTTON,
    SUPPORT_ERROR_TOAST_DESCRIPTION,
    SUPPORT_ERROR_TOAST_TITLE,
    SUPPORT_UNAVAILABLE_DESCRIPTION,
    SUPPORT_UNAVAILABLE_TITLE,
    TOAST_TITLE_ERROR,
} from "@ui-config/strings";

const SUPPORT_PATH_PREFIX = "/dashboard";
const LOADER_MARKER = "data-support-chat";

type ChatCommand = [string, unknown?];
interface ChatGlobal {
    q?: ChatCommand[];
    push: (...command: ChatCommand) => void;
}

function chatGlobal(): ChatGlobal {
    const w = window as unknown as { FrontLit?: ChatGlobal };
    if (!w.FrontLit) {
        // The standard queue stub: calls made before the loader arrives are
        // replayed once it has loaded.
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

function loadChat(config: SupportChatConfig) {
    if (document.querySelector(`script[${LOADER_MARKER}]`)) {
        return;
    }
    chatGlobal().push("init", { teamId: config.teamId, launcher: false });
    const script = document.createElement("script");
    script.async = true;
    script.src = config.loaderUrl;
    script.setAttribute(LOADER_MARKER, "");
    document.head.appendChild(script);
}

export function isSupportPath(pathname: string | null) {
    return (
        !!pathname &&
        (pathname === SUPPORT_PATH_PREFIX ||
            pathname.startsWith(`${SUPPORT_PATH_PREFIX}/`))
    );
}

function asText(node: ReactNode) {
    return typeof node === "string" || typeof node === "number"
        ? String(node)
        : undefined;
}

/** Loads the support chat on dashboard pages and closes it outside them. */
export function SupportChat({ config }: { config?: SupportChatConfig }) {
    const pathname = usePathname();
    const onSupportPath = isSupportPath(pathname);

    useEffect(() => {
        if (!config) {
            return;
        }
        if (onSupportPath) {
            loadChat(config);
        } else if (document.querySelector(`script[${LOADER_MARKER}]`)) {
            chatGlobal().push("close");
        }
    }, [config, onSupportPath]);

    return null;
}

/**
 * Returns a function that starts a support session for the signed-in user and
 * opens the chat with it, optionally with an error attached.
 */
export function useContactSupport() {
    const { toast } = useToast();

    return useCallback(
        async (error?: SupportSessionRequest["error"]) => {
            const body: SupportSessionRequest = {
                page: `${window.location.pathname}${window.location.search}`,
                error,
            };
            try {
                const response = await fetch("/api/support/session", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                });
                if (!response.ok) {
                    throw new Error(
                        `Support session failed: ${response.status}`,
                    );
                }
                const { token } = await response.json();
                chatGlobal().push("open", { token });
            } catch {
                toast({
                    title: SUPPORT_UNAVAILABLE_TITLE,
                    description: SUPPORT_UNAVAILABLE_DESCRIPTION,
                });
            }
        },
        [toast],
    );
}

/**
 * On dashboard pages, replaces an error toast's raw message with a friendly
 * one and a button that opens the support chat with the error attached.
 * Returns undefined when support isn't available, leaving toasts unchanged.
 */
export function useSupportErrorToasts(config?: SupportChatConfig) {
    const pathname = usePathname();
    const contactSupport = useContactSupport();
    const enabled = !!config && isSupportPath(pathname);

    const mapToast = useCallback(
        (item: ToasterToast): ToasterToast => {
            const isError =
                item.variant === "destructive" ||
                item.title === TOAST_TITLE_ERROR;
            if (!isError) {
                return item;
            }
            const error = {
                title: asText(item.title),
                message: asText(item.description),
            };
            return {
                ...item,
                title: SUPPORT_ERROR_TOAST_TITLE,
                description: SUPPORT_ERROR_TOAST_DESCRIPTION,
                action: (
                    <ToastAction
                        altText={SUPPORT_CONTACT_BUTTON}
                        onClick={() => void contactSupport(error)}
                    >
                        {SUPPORT_CONTACT_BUTTON}
                    </ToastAction>
                ),
            };
        },
        [contactSupport],
    );

    return enabled ? mapToast : undefined;
}
