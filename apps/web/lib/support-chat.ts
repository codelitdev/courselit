import constants from "@config/constants";
import type { SupportChatConfig } from "@courselit/common-models";

const DEFAULT_API_URL = "https://api.frontlit.app";
const DEFAULT_EMBED_URL = "https://embed.frontlit.app";

/**
 * In-app support runs only on the hosted (multitenant) app, and only when a
 * support team is configured. Self-hosted setups never get it.
 */
export function isSupportChatEnabled() {
    return (
        constants.multitenant &&
        !!process.env.FRONTLIT_TEAM_ID &&
        !!process.env.FRONTLIT_SUPPORT_API_KEY
    );
}

export function getSupportChatConfig(): SupportChatConfig | undefined {
    if (!isSupportChatEnabled()) {
        return undefined;
    }
    const embedUrl = (
        process.env.FRONTLIT_EMBED_URL || DEFAULT_EMBED_URL
    ).replace(/\/$/, "");
    return {
        teamId: process.env.FRONTLIT_TEAM_ID!,
        loaderUrl: `${embedUrl}/chat.js`,
    };
}

export function getSupportApiUrl() {
    return (process.env.FRONTLIT_API_URL || DEFAULT_API_URL).replace(/\/$/, "");
}
