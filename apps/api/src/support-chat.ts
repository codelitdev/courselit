import { createPlatformError, type PlatformError } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import type { AppDb } from "./types.js";
import * as schema from "./db/schema/index.js";
import { schoolSiteUrl } from "./membership-events.js";

const DEFAULT_API_URL = "https://api.frontlit.app";
const DEFAULT_EMBED_URL = "https://embed.frontlit.app";

/** What the admin needs to load the chat: the team and the loader script. */
export type SupportChatSettings = {
  enabled: boolean;
  teamId: string | null;
  loaderUrl: string | null;
};

export type SupportSessionInput = {
  contact: { email: string; name?: string; externalId: string };
  account: { id: string; name: string; url?: string };
  context: { page: string; errorTitle?: string; error?: string; userAgent?: string };
};

/**
 * The in-app support chat run by CourseLit's team. Only the hosted product
 * has it; a self-hosted installation has no one on the other end.
 */
export type SupportChatClient = {
  settings(): SupportChatSettings;
  /** Starts a support session and returns the token the chat opens with. */
  createSession(input: SupportSessionInput): Promise<{ token: string }>;
};

const DISABLED_SETTINGS: SupportChatSettings = {
  enabled: false,
  teamId: null,
  loaderUrl: null,
};

export class DisabledSupportChatClient implements SupportChatClient {
  settings() {
    return DISABLED_SETTINGS;
  }

  async createSession(): Promise<{ token: string }> {
    throw new Error("support_chat_disabled");
  }
}

export class HttpSupportChatClient implements SupportChatClient {
  constructor(
    private readonly options: {
      teamId: string;
      apiKey: string;
      apiUrl: string;
      embedUrl: string;
    },
    private readonly request: typeof fetch = fetch,
  ) {}

  settings(): SupportChatSettings {
    return {
      enabled: true,
      teamId: this.options.teamId,
      loaderUrl: `${this.options.embedUrl}/chat.js`,
    };
  }

  async createSession(input: SupportSessionInput): Promise<{ token: string }> {
    const response = await this.request(`${this.options.apiUrl}/support-sessions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-frontlit-apikey": this.options.apiKey,
      },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(`support_session_request_failed_${response.status}`);
    }
    const body = (await response.json()) as { token?: unknown };
    if (typeof body.token !== "string" || !body.token) {
      throw new Error("support_session_token_missing");
    }
    return { token: body.token };
  }
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/** The chat is configured on the hosted product only, never when self-hosted. */
export function createSupportChatClientFromEnv(
  billingMode: "cloud" | "oss",
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
): SupportChatClient {
  const teamId = env.FRONTLIT_TEAM_ID?.trim();
  const apiKey = env.FRONTLIT_SUPPORT_API_KEY?.trim();
  if (billingMode !== "cloud" || !teamId || !apiKey) {
    return new DisabledSupportChatClient();
  }
  return new HttpSupportChatClient(
    {
      teamId,
      apiKey,
      // The server-side API, which may be an in-cluster address.
      apiUrl: trimSlash(env.FRONTLIT_SERVER?.trim() || DEFAULT_API_URL),
      // Loaded by the browser, so it must be a public address.
      embedUrl: trimSlash(env.FRONTLIT_EMBED_URL?.trim() || DEFAULT_EMBED_URL),
    },
    request,
  );
}

/**
 * Starts a support session for the signed-in team member. Who they are and
 * which school they are in come from the server; the browser only sends the
 * page they are on and the error they saw.
 */
export async function startSupportSession(
  db: AppDb,
  client: SupportChatClient,
  input: {
    schoolId: string;
    userId: string;
    page: string;
    error?: { title?: string; message?: string };
    userAgent?: string;
  },
): Promise<
  { ok: true; value: { token: string } } | { ok: false; error: PlatformError }
> {
  if (!client.settings().enabled) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const [user] = await db
    .select({ id: schema.user.id, email: schema.user.email, name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, input.userId))
    .limit(1);
  const [school] = await db
    .select({ publicId: schema.schools.publicId, name: schema.schools.name })
    .from(schema.schools)
    .where(eq(schema.schools.id, input.schoolId))
    .limit(1);
  if (!user || !school) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const url = (await schoolSiteUrl(db, input.schoolId)) ?? undefined;
  try {
    const session = await client.createSession({
      contact: {
        email: user.email,
        name: user.name?.trim() || undefined,
        externalId: user.id,
      },
      account: { id: school.publicId, name: school.name, url },
      context: {
        page: input.page,
        ...(input.error?.title ? { errorTitle: input.error.title } : {}),
        ...(input.error?.message ? { error: input.error.message } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
      },
    });
    return { ok: true, value: session };
  } catch {
    return {
      ok: false,
      error: createPlatformError("internal_error", {
        safeDetails: { reason: "support_unavailable" },
      }),
    };
  }
}
