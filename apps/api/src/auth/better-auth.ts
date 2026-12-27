import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as authSchema from "../db/schema/auth.generated.js";
import { platformGoogleAvailable } from "../sign-in-policy.js";
import type { AppDb } from "../types.js";
import {
  AUTH_BASE_PATH,
  adminAuthOptions,
  authUrls,
  buildDashboardGoogleOptions,
} from "./options.js";

export function createAdminAuth(input: {
  db: AppDb;
  publicApiUrl: string;
  secret: string;
  webOrigin?: string;
}) {
  if (input.secret.length < 32) {
    throw new Error("better_auth_secret_too_short");
  }
  const urls = authUrls(input.publicApiUrl, input.webOrigin);
  const optionsInput = {
    publicApiUrl: input.publicApiUrl,
    secret: input.secret,
    webOrigin: urls.webOrigin,
    db: input.db,
    database: drizzleAdapter(input.db, {
      provider: "pg",
      schema: authSchema,
    }),
  };
  const auth = betterAuth(adminAuthOptions(optionsInput));
  // Only when the dashboard is on another host: on one host, the main
  // instance's return address is already right.
  const dashboardGoogleAuth =
    platformGoogleAvailable() &&
    new URL(urls.webOrigin).origin !== new URL(urls.publicApiUrl).origin
      ? betterAuth(buildDashboardGoogleOptions(optionsInput))
      : null;
  const oauthResourceClient = oauthProviderResourceClient(auth);
  return {
    auth,
    dashboardGoogleAuth,
    oauthResourceClient,
    ...urls,
    authBasePath: AUTH_BASE_PATH,
  };
}

const DASHBOARD_GOOGLE_PATHS = new Set([
  `${AUTH_BASE_PATH}/sign-in/social`,
  `${AUTH_BASE_PATH}/callback/google`,
]);

/**
 * Whether a request is a step of Google sign-in made through the dashboard,
 * which names its own host in `X-Forwarded-Host`. The header only picks between
 * the two configured hosts: any other value means the API's.
 */
export function isDashboardGoogleRequest(
  webOrigin: string,
  request: { path: string; forwardedHost: string | string[] | undefined },
): boolean {
  if (!DASHBOARD_GOOGLE_PATHS.has(request.path)) return false;
  // Proxies in between append to the list; the browser-facing host is first.
  const host = String(request.forwardedHost ?? "").split(",")[0]!.trim().toLowerCase();
  return host === new URL(webOrigin).host;
}

export type AdminAuth = ReturnType<typeof createAdminAuth>;
