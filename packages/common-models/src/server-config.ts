export interface SupportChatConfig {
    teamId: string;
    loaderUrl: string;
}

export interface ServerConfig {
    turnstileSiteKey: string;
    queueServer: string;
    cacheEnabled: boolean;
    recaptchaSiteKey?: string;
    /** Set only on the hosted (multitenant) app with a support team configured. */
    supportChat?: SupportChatConfig;
}

export interface SupportSessionRequest {
    page: string;
    error?: {
        title?: string;
        message?: string;
    };
}
