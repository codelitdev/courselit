import {
  createOAuthProviderOptions,
  secureCookieOptions,
  secureEmailAndPasswordOptions,
  secureSessionOptions,
  sessionCookieName,
} from "@codelitdev/oauth-server-kit/better-auth";
import { createCimdClientDiscovery } from "@better-auth/cimd";
import { createAuthMiddleware, getIP, getSessionFromCtx } from "better-auth/api";
import { captcha, emailOTP } from "better-auth/plugins";
import { jwt } from "better-auth/plugins/jwt";
import { oauthProvider } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";
import type { AppDb } from "../types.js";
import { assertUserPictureAllowed, isGooglePictureUrl } from "../account-images.js";
import { escapeHtml, sendSystemMail } from "../system-mail.js";
import { CAPTCHA_AUTH_ENDPOINTS, captchaSettings } from "../captcha.js";
import { fetchClientMetadataResource } from "./cimd-fetch.js";
import { limitNewClientDiscovery } from "./client-metadata-limits.js";
import { assertStaffCodeAllowed, staffCodeAction } from "./staff-code-limits.js";
import { CLIENT_IP_HEADER } from "./api-key-throttle.js";
import { isShadowUser } from "../shadow-users.js";
import { platformGoogleAvailable } from "../sign-in-policy.js";
import { hostedSignInFailedUrl } from "../hosted-sign-in-failed.js";
import { ProductEvent, signUpMethod, trackProductEvent } from "../product-events.js";
import { assertStaffSignUpAllowed, STAFF_SIGN_UP_ENDPOINTS } from "../signup-guard.js";

export const AUTH_COOKIE_PREFIX = "courselit";

/**
 * CourseLit's Better Auth `advanced` cookie settings, from the kit: `__Host-`
 * session cookies over https (plain names on http local dev), and Better
 * Auth reads the client address only from the header the Express edge sets.
 */
export function authCookieAdvancedOptions(publicApiUrl: string) {
  return secureCookieOptions({
    baseURL: publicApiUrl,
    cookiePrefix: AUTH_COOKIE_PREFIX,
    clientIpHeader: CLIENT_IP_HEADER,
  });
}

/** The session cookie name Better Auth uses for this public API URL. */
export function adminSessionCookieName(publicApiUrl: string): string {
  return sessionCookieName(authCookieAdvancedOptions(publicApiUrl));
}
export const DATA_READ_SCOPE = "data:read";
export const DATA_WRITE_SCOPE = "data:write";
// MCP clients request exactly these. `offline_access` gets them a refresh
// token instead of a new consent every time the access token expires.
export const MCP_SCOPES_SUPPORTED = [
  DATA_READ_SCOPE,
  DATA_WRITE_SCOPE,
  "offline_access",
] as const;

export function oauthProviderInput(urls: ReturnType<typeof authUrls>) {
  return createOAuthProviderOptions({
    loginPage: `${urls.publicApiUrl}/oauth/login`,
    consentPage: `${urls.publicApiUrl}/oauth/consent`,
    scopes: [
      "openid",
      "profile",
      "email",
      "offline_access",
      DATA_READ_SCOPE,
      DATA_WRITE_SCOPE,
    ],
    validAudiences: [urls.restResource, urls.mcpResource],
    allowDynamicClientRegistration: true,
    allowUnauthenticatedDynamicClientRegistration: true,
    clientRegistrationDefaultScopes: ["openid", "profile", "email"],
    clientRegistrationAllowedScopes: [
      "offline_access",
      DATA_READ_SCOPE,
      DATA_WRITE_SCOPE,
    ],
  });
}

export function buildBetterAuthOptions(input: {
  database?: any;
  publicApiUrl: string;
  webOrigin?: string;
  secret: string;
  db?: AppDb;
}) {
  const urls = authUrls(input.publicApiUrl, input.webOrigin);

  const isProduction = process.env.NODE_ENV === "production";
  const turnstile = captchaSettings();
  return {
    secret: input.secret,
    baseURL: input.publicApiUrl,
    basePath: AUTH_BASE_PATH,
    advanced: authCookieAdvancedOptions(input.publicApiUrl),
    // Only CourseLit's own hosts. School websites never call Better Auth:
    // learners sign in to a school through school-scoped routes, so a host a
    // school controls never holds a CourseLit-wide session.
    trustedOrigins: async (request?: Request) => {
      const origins: string[] = [
        input.publicApiUrl,
        ...(input.webOrigin ? [input.webOrigin] : []),
        ...(isProduction
          ? []
          : [
              "http://localhost:*",
              "http://localhost",
              "https://localhost:*",
              "https://localhost",
              "http://127.0.0.1:*",
              "http://127.0.0.1",
              "https://127.0.0.1:*",
              "https://127.0.0.1",
            ]),
      ];
      const originHeader = request?.headers.get("origin");
      if (!isProduction && originHeader) {
        try {
          const parsedUrl = new URL(originHeader);
          if (parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1") {
            origins.push(parsedUrl.origin);
          }
        } catch {}
      }
      return origins;
    },
    user: {
      modelName: "user",
      fields: {
        email: "email",
        name: "name",
        image: "image",
        emailVerified: "emailVerified",
        createdAt: "createdAt",
        updatedAt: "updatedAt",
      },
    },
    session: {
      modelName: "session",
      // No cookie cache: a revoked session stops working immediately.
      ...secureSessionOptions(),
    },
    account: {
      modelName: "account",
    },
    // Shadow users own SSO-created school accounts and never get a
    // CourseLit-wide session, whatever else goes wrong.
    databaseHooks: {
      // Staff accounts only: learners, contacts and shadow users are inserted
      // directly, never through better-auth.
      user: {
        create: {
          // Also covers Google sign-ups, which skip the email-code endpoints.
          before: async (user: { email: string; image?: string | null }) => {
            assertStaffSignUpAllowed(user.email);
            // The email-code sign-up takes a picture address from the client.
            // Nobody has uploads yet, so only Google's can be real.
            if (user.image && !isGooglePictureUrl(user.image)) {
              return { data: { image: null } };
            }
          },
          after: async (user: { id: string }, context?: { path?: string } | null) => {
            trackProductEvent({
              event: ProductEvent.SIGNED_UP,
              userId: user.id,
              properties: { method: signUpMethod(context?.path) },
            });
          },
        },
      },
      session: {
        create: {
          before: async (session: { userId: string }) => {
            if (input.db && (await isShadowUser(input.db, session.userId))) {
              return false as const;
            }
          },
        },
      },
    },
    verification: {
      modelName: "verification",
    },
    hooks: {
      before: createAuthMiddleware(async (context) => {
        if (context.path === "/update-user" && input.db) {
          const image = (context.body as { image?: unknown } | undefined)?.image;
          // Better Auth itself refuses the request without a session.
          const session = image ? await getSessionFromCtx(context) : null;
          if (session) await assertUserPictureAllowed(input.db, session.user, image);
        }
        // The hosted sign-in page doesn't say where a failed Google sign-in
        // goes, and Better Auth's own error page is a bare API address.
        const oauthQuery = (context.body as { oauth_query?: unknown } | undefined)
          ?.oauth_query;
        if (context.path === "/sign-in/social" && typeof oauthQuery === "string") {
          return {
            context: {
              body: {
                ...context.body,
                errorCallbackURL: hostedSignInFailedUrl(urls.publicApiUrl, oauthQuery),
              },
            },
          };
        }
        const email = (context.body as { email?: unknown } | undefined)?.email;
        if (typeof email !== "string") return;
        // Refuse a new account on a disposable domain before its sign-in code
        // is even sent. Existing staff on such a domain can still sign in.
        if ((STAFF_SIGN_UP_ENDPOINTS as readonly string[]).includes(context.path)) {
          try {
            assertStaffSignUpAllowed(email);
          } catch (error) {
            const existing = await context.context.internalAdapter.findUserByEmail(
              email.trim().toLowerCase(),
            );
            if (!existing) throw error;
          }
        }
        // Codes sent to, and tried for, one address, whoever asks.
        const action = staffCodeAction(context.path);
        if (action && input.db) {
          const headers = context.headers ?? context.request?.headers;
          await assertStaffCodeAllowed(input.db, {
            action,
            email,
            address: headers ? getIP(headers, context.context.options) : null,
          });
        }
      }),
    },
    rateLimit: {
      window: 60,
      max: 100,
    },
    // Nobody signs in with a password: staff use email codes or Google, and
    // learners use their school's own sign-in.
    emailAndPassword: secureEmailAndPasswordOptions(),
    ...(platformGoogleAvailable()
      ? {
          socialProviders: {
            google: {
              clientId: process.env.GOOGLE_CLIENT_ID!,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
              // Always show the account picker, so a school website can't
              // sign a visitor in silently with whichever account is active.
              prompt: "select_account",
            },
          },
        }
      : {}),
    ...(input.database ? { database: input.database } : {}),
    plugins: [
      ...(turnstile
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: turnstile.secretKey,
              endpoints: CAPTCHA_AUTH_ENDPOINTS,
            }),
          ]
        : []),
      jwt(),
      emailOTP({
        overrideDefaultEmailVerification: true,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          await sendVerificationOTP({ email, otp, type });
        },
      }),
      oauthProvider({
        ...oauthProviderInput(urls),
        clientRegistrationDefaultResources: [urls.mcpResource],
        // What the `cimd` plugin installs, with a limit on unknown clients.
        extensions: [
          {
            clientDiscovery: limitNewClientDiscovery(
              createCimdClientDiscovery({
                fetchClientMetadataResource,
                metadataProfile: "mcp-2026-07-28",
                metadataRevalidationInterval: "60m",
                metadataFetchPolicy: { minimumFetchInterval: 0 },
                originBoundFields: ["post_logout_redirect_uris", "client_uri"],
              }),
            ),
          },
        ],
      }),
    ],
  } satisfies BetterAuthOptions;
}

/**
 * Options for the second Better Auth instance, which runs Google sign-in for
 * the dashboard. Google's return address follows `baseURL`, and the cookie that
 * ties a sign-in to its browser belongs to the host it started on, so a sign-in
 * started on the dashboard has to come back to the dashboard.
 *
 * Accounts, sessions, cookie names and sign-up rules are the main instance's.
 * It has none of the plugins: the OAuth server takes its issuer and endpoints
 * from `baseURL`, which must stay the API's.
 */
export function buildDashboardGoogleOptions(
  input: Parameters<typeof buildBetterAuthOptions>[0] & { webOrigin: string },
) {
  const options = buildBetterAuthOptions(input);
  const dashboard = new URL(input.webOrigin).origin;
  return {
    ...options,
    baseURL: dashboard,
    // Without this, an https dashboard in front of an http API would name its
    // cookies differently from the main instance, which reads them.
    advanced: { useSecureCookies: false, ...options.advanced },
    // For failures that can't be tied to a sign-in, e.g. an expired one.
    onAPIError: { errorURL: `${dashboard}/login` },
    plugins: [],
  } satisfies BetterAuthOptions;
}

export async function sendVerificationOTP(
  params: {
    email: string;
    otp: string;
    type: "sign-in" | "email-verification" | "forget-password" | "change-email";
  },
  options?: {
    env?: { NODE_ENV?: string };
    deliver?: typeof sendSystemMail;
  },
) {
  const subject =
    params.type === "sign-in"
      ? "Your CourseLit Sign-in Code"
      : params.type === "forget-password"
        ? "Reset Your CourseLit Password"
        : "Verify Your CourseLit Email";

  const description =
    params.type === "sign-in"
      ? "Enter the following code to complete your CourseLit sign-in:"
      : params.type === "forget-password"
        ? "Enter the following code to reset your password:"
        : "Enter the following code to verify your email address:";

  const html = `
    <!doctype html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; color: #1a1a1a;">
        <h2 style="margin-top: 0; color: #111;">CourseLit Security Code</h2>
        <p>${description}</p>
        <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; padding: 16px 24px; background: #f3f4f6; border-radius: 8px; width: fit-content; margin: 24px 0;">
          ${escapeHtml(params.otp)}
        </div>
        <p style="color: #666; font-size: 14px;">This code will expire in 5 minutes. If you did not request this, you can ignore this email.</p>
      </body>
    </html>
  `;

  const text = `${description} ${params.otp} (expires in 5 minutes)`;

  const env = options?.env ?? process.env;
  if (env.NODE_ENV !== "production") {
    console.info(`[CourseLit OTP] ${params.type} for ${params.email}: ${params.otp}`);
  }

  await (options?.deliver ?? sendSystemMail)({
    to: params.email,
    subject,
    text,
    html,
  });
}

export const AUTH_BASE_PATH = "/api/auth";
export const adminAuthOptions = buildBetterAuthOptions;

export function authUrls(
  publicApiUrl: string,
  webOrigin?: string,
  basePath = AUTH_BASE_PATH,
) {
  const normalized = publicApiUrl.replace(/\/$/, "");
  return {
    publicApiUrl: normalized,
    webOrigin: (webOrigin ?? normalized).replace(/\/$/, ""),
    issuer: `${normalized}${basePath}`,
    restResource: `${normalized}/api`,
    mcpResource: `${normalized}/mcp`,
  };
}
