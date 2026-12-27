import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { dispatch } from "../dispatch.js";
import { createExpressApp } from "../express-app.js";
import { createPgliteRuntime, type Runtime } from "../runtime.js";
import { isDashboardGoogleRequest } from "./better-auth.js";

const API = "https://api.example.com";
const DASH = "https://dash.example.com";
const CALLBACK = "/api/auth/callback/google";
const SESSION = "__Host-courselit.session_token";
const STATE = "__Host-courselit.state";

const saved = [process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET];
const realFetch = globalThis.fetch;
const restore = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

beforeEach(() => {
  process.env.GOOGLE_CLIENT_ID = "test-google-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
});
afterEach(() => {
  restore("GOOGLE_CLIENT_ID", saved[0]);
  restore("GOOGLE_CLIENT_SECRET", saved[1]);
  globalThis.fetch = realFetch;
});

type Profile = { sub: string; email: string; email_verified: boolean; name: string };
const profile = (email: string, overrides: Partial<Profile> = {}): Profile => ({
  sub: `google-${email}`,
  email,
  email_verified: true,
  name: "Google Person",
  ...overrides,
});

/** An API with Google's token endpoint faked; everything else is real. */
async function withApi(
  run: (api: {
    runtime: Runtime;
    /** The return address each code was exchanged for. */
    exchanged: string[];
    google: { profile: Profile };
    request: (
      path: string,
      init?: { method?: string; host?: string; cookie?: string; body?: unknown },
    ) => Promise<Response>;
  }) => Promise<void>,
  urls: { publicApiUrl: string; webOrigin?: string } = {
    publicApiUrl: API,
    webOrigin: DASH,
  },
) {
  const runtime = await createPgliteRuntime(urls);
  // Better Auth skips its origin checks under a test runner; keep them on here.
  for (const auth of [runtime.auth.auth, runtime.auth.dashboardGoogleAuth]) {
    if (auth) (await auth.$context).skipOriginCheck = false;
  }
  const exchanged: string[] = [];
  const google = { profile: profile("owner@example.com") };
  const runtimeFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== "https://oauth2.googleapis.com/token") return runtimeFetch(input, init);
    const body = new URLSearchParams(String(init?.body));
    exchanged.push(body.get("redirect_uri")!);
    const part = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    return Response.json({
      access_token: "google-access-token",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: `${part({ alg: "RS256" })}.${part(google.profile)}.${part("signature")}`,
    });
  }) as typeof fetch;
  const app = createExpressApp(runtime);
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run({
      runtime,
      exchanged,
      google,
      request: (path, init = {}) =>
        realFetch(`${base}${path}`, {
          method: init.method ?? (init.body ? "POST" : "GET"),
          redirect: "manual",
          headers: {
            accept: "text/html",
            ...(init.host ? { "x-forwarded-host": init.host } : {}),
            ...(init.cookie ? { cookie: init.cookie } : {}),
            ...(init.body
              ? {
                  "content-type": "application/json",
                  origin: init.host === "dash.example.com" ? DASH : API,
                }
              : {}),
          },
          ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        }),
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.close();
  }
}

type Api = Parameters<Parameters<typeof withApi>[0]>[0];

const cookieFrom = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0]!)
    .find((cookie) => cookie.startsWith(`${name}=`) && cookie.length > name.length + 1);

const dashboardBody = {
  provider: "google",
  callbackURL: `${DASH}/products?tab=all`,
  errorCallbackURL: `${DASH}/login?next=%2Fproducts%3Ftab%3Dall`,
};

async function start(api: Api, host?: string, body: unknown = dashboardBody) {
  const response = await api.request("/api/auth/sign-in/social", { host, body });
  expect(response.status).toBe(200);
  const url = new URL(((await response.json()) as { url: string }).url);
  return {
    returnAddress: url.searchParams.get("redirect_uri"),
    prompt: url.searchParams.get("prompt"),
    state: url.searchParams.get("state")!,
    cookie: cookieFrom(response, STATE)!,
  };
}

const dash = "dash.example.com";
const back = (state: string) => `${CALLBACK}?code=code&state=${state}`;

describe.serial("staff Google sign-in on the dashboard", () => {
  it("returns to the dashboard, signs in, and keeps the destination", async () => {
    await withApi(async (api) => {
      const started = await start(api, dash);
      expect(started.returnAddress).toBe(`${DASH}${CALLBACK}`);
      expect(started.prompt).toBe("select_account");

      const done = await api.request(back(started.state), {
        host: dash,
        cookie: started.cookie,
      });
      expect(done.status).toBe(302);
      expect(done.headers.get("location")).toBe(`${DASH}/products?tab=all`);
      expect(api.exchanged).toEqual([`${DASH}${CALLBACK}`]);
      for (const cookie of done.headers.getSetCookie()) {
        expect(cookie.startsWith("__Host-courselit.")).toBe(true);
        expect(cookie).not.toMatch(/Domain=/i);
      }

      // The main instance, which serves everything else, accepts the session,
      // and it counts as a recent sign-in.
      const session = await api.runtime.auth.auth.api.getSession({
        headers: new Headers({ cookie: cookieFrom(done, SESSION)! }),
      });
      expect(session?.user).toMatchObject({
        email: "owner@example.com",
        emailVerified: true,
      });
      expect(Date.now() - session!.session.createdAt.getTime()).toBeLessThan(60_000);
    });
  });

  it("refuses a missing, wrong or replayed state cookie", async () => {
    await withApi(async (api) => {
      const started = await start(api, dash);
      const other = await start(api, dash);
      for (const cookie of [undefined, other.cookie, `${STATE}=forged.signature`]) {
        const refused = await api.request(back(started.state), { host: dash, cookie });
        expect(refused.status).toBe(302);
        const location = new URL(refused.headers.get("location")!);
        expect(location.origin + location.pathname).toBe(`${DASH}/login`);
        expect(location.searchParams.get("error")).toBe("state_mismatch");
        expect(location.searchParams.get("next")).toBe("/products?tab=all");
        expect(cookieFrom(refused, SESSION)).toBeUndefined();
      }
      expect(api.exchanged).toEqual([]);

      const mine = { host: dash, cookie: started.cookie };
      expect(
        cookieFrom(await api.request(back(started.state), mine), SESSION),
      ).toBeDefined();
      const replay = await api.request(back(started.state), mine);
      expect(replay.headers.get("location")).toBe(`${DASH}/login?error=state_mismatch`);
      expect(cookieFrom(replay, SESSION)).toBeUndefined();
    });
  });

  it("goes back to the sign-in page when the person cancels", async () => {
    await withApi(async (api) => {
      const started = await start(api, dash);
      const cancelled = await api.request(
        `${CALLBACK}?error=access_denied&state=${started.state}`,
        { host: dash, cookie: started.cookie },
      );
      expect(cancelled.headers.get("location")).toBe(
        `${DASH}/login?next=%2Fproducts%3Ftab%3Dall&error=access_denied`,
      );
    });
  });

  it("only ever returns to a configured host, whatever host is forwarded", async () => {
    await withApi(async (api) => {
      for (const host of [
        undefined,
        "evil.example",
        "school.example.com",
        "dash.example.com.evil.example",
        "dash.example.com:8443",
        "evil.example, dash.example.com",
      ]) {
        expect((await start(api, host)).returnAddress).toBe(`${API}${CALLBACK}`);
      }
      // Nor can a sign-in send people, or a session, to another site.
      for (const field of ["callbackURL", "errorCallbackURL"]) {
        const refused = await api.request("/api/auth/sign-in/social", {
          host: dash,
          body: { ...dashboardBody, [field]: "https://school.example.com/steal" },
        });
        expect(refused.status).toBe(403);
      }
    });
  });

  it("applies the staff sign-up rules to new Google accounts", async () => {
    await withApi(async (api) => {
      api.google.profile = profile("someone@mailinator.com");
      const started = await start(api, dash);
      const refused = await api.request(back(started.state), {
        host: dash,
        cookie: started.cookie,
      });
      const location = new URL(refused.headers.get("location")!);
      expect(location.searchParams.get("error")).toBe("DISPOSABLE_EMAIL");
      expect(cookieFrom(refused, SESSION)).toBeUndefined();
      expect(
        await api.runtime.db
          .select()
          .from(schema.user)
          .where(eq(schema.user.email, "someone@mailinator.com")),
      ).toEqual([]);
    });
  });

  it("links to the account with the same email only when both sides are verified", async () => {
    await withApi(async (api) => {
      const { auth } = api.runtime.auth;
      const signInWithCode = async (email: string) => {
        const otp = await auth.api.createVerificationOTP({
          body: { email, type: "sign-in" },
        });
        return auth.api.signInEmailOTP({ body: { email, otp, name: "Code" } });
      };
      const signInWithGoogle = async () => {
        const started = await start(api, dash);
        const done = await api.request(back(started.state), {
          host: dash,
          cookie: started.cookie,
        });
        const cookie = cookieFrom(done, SESSION);
        const session = cookie
          ? await auth.api.getSession({ headers: new Headers({ cookie }) })
          : null;
        const location = new URL(done.headers.get("location")!);
        return { userId: session?.user.id, error: location.searchParams.get("error") };
      };

      const existing = await signInWithCode("both@example.com");
      api.google.profile = profile("both@example.com", { email_verified: false });
      expect((await signInWithGoogle()).error).toBe("account_not_linked");
      api.google.profile = profile("both@example.com");
      expect(await signInWithGoogle()).toEqual({
        userId: existing.user.id,
        error: null,
      });

      // A school's contact has an unverified account until they sign in once.
      const now = new Date();
      await api.runtime.db.insert(schema.user).values({
        id: "contact-user",
        name: "Contact",
        email: "contact@example.com",
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      });
      api.google.profile = profile("contact@example.com");
      expect((await signInWithGoogle()).error).toBe("account_not_linked");
      await signInWithCode("contact@example.com");
      expect(await signInWithGoogle()).toEqual({ userId: "contact-user", error: null });
    });
  });

  it("works over plain http in local development", async () => {
    await withApi(
      async (api) => {
        const response = await api.request("/api/auth/sign-in/social", {
          host: "localhost:3000",
          body: { provider: "google", callbackURL: "http://localhost:3000/" },
        });
        const { url } = (await response.json()) as { url: string };
        expect(new URL(url).searchParams.get("redirect_uri")).toBe(
          `http://localhost:3000${CALLBACK}`,
        );
        expect(cookieFrom(response, "courselit.state")).toBeDefined();
      },
      { publicApiUrl: "http://127.0.0.1:4999", webOrigin: "http://localhost:3000" },
    );
  });

  it("uses the one address when the API and the dashboard share a host", async () => {
    await withApi(
      async (api) => {
        expect(api.runtime.auth.dashboardGoogleAuth).toBeNull();
        const started = await start(api, "api.example.com", {
          provider: "google",
          callbackURL: `${API}/`,
        });
        expect(started.returnAddress).toBe(`${API}${CALLBACK}`);
        const done = await api.request(back(started.state), {
          host: "api.example.com",
          cookie: started.cookie,
        });
        expect(cookieFrom(done, SESSION)).toBeDefined();
      },
      { publicApiUrl: API },
    );
  });
});

describe.serial("Google on the hosted sign-in page", () => {
  /** Starts a client's authorization and returns the signed page query. */
  async function authorize(api: Api) {
    const registered = await api.request("/api/auth/oauth2/register", {
      body: {
        client_name: "Assistant",
        redirect_uris: ["https://client.example/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    });
    const { client_id } = (await registered.json()) as { client_id: string };
    const query = new URLSearchParams({
      client_id,
      response_type: "code",
      redirect_uri: "https://client.example/callback",
      scope: "openid",
      state: "client-state",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    });
    const response = await api.request(`/api/auth/oauth2/authorize?${query}`);
    const login = new URL(response.headers.get("location")!);
    expect(login.origin + login.pathname).toBe(`${API}/oauth/login`);
    return login.search.slice(1);
  }

  it("returns to the API and continues the app's authorization", async () => {
    await withApi(async (api) => {
      const query = await authorize(api);
      const page = await (await api.request(`/oauth/login?${query}`)).text();
      expect(page).toContain("Continue with Google");

      const started = await start(api, undefined, {
        provider: "google",
        oauth_query: query,
      });
      expect(started.returnAddress).toBe(`${API}${CALLBACK}`);
      const done = await api.request(back(started.state), { cookie: started.cookie });
      expect(done.status).toBe(302);
      const next = new URL(done.headers.get("location")!);
      expect(next.origin + next.pathname).toBe(`${API}/oauth/consent`);
      expect(cookieFrom(done, SESSION)).toBeDefined();
    });
  });

  it("explains a cancelled sign-in and lets the person try again", async () => {
    await withApi(async (api) => {
      const query = await authorize(api);
      const started = await start(api, undefined, {
        provider: "google",
        oauth_query: query,
      });
      const cancelled = await api.request(
        `${CALLBACK}?error=access_denied&state=${started.state}`,
        { cookie: started.cookie },
      );
      const failed = new URL(cancelled.headers.get("location")!);
      expect(failed.origin + failed.pathname).toBe(`${API}/oauth/login/failed`);
      const page = await (await api.request(failed.pathname + failed.search)).text();
      expect(page).toContain("Google sign-in was cancelled.");
      const href = page.match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&");
      expect(href).toBe(`/oauth/login?${query}`);

      const hostile = await (
        await api.request(
          `/oauth/login/failed?error=x&error_description=pwned&request=${encodeURIComponent('"><script>alert(1)</script>')}`,
        )
      ).text();
      expect(hostile).not.toContain("<script>");
      expect(hostile).not.toContain("pwned");
    });
  });

  it("keeps the OAuth server's addresses whatever host is forwarded", async () => {
    await withApi(async (api) => {
      for (const path of [
        "/.well-known/oauth-authorization-server/api/auth",
        "/.well-known/oauth-protected-resource/mcp",
        "/api/auth/.well-known/openid-configuration",
      ]) {
        const direct = await api.request(path);
        expect(direct.status).toBe(200);
        const body = await direct.text();
        expect(body).toContain(API);
        expect(body).not.toContain(DASH);
        expect(await (await api.request(path, { host: dash })).text()).toBe(body);
      }
    });
  });
});

describe.serial("without Google keys", () => {
  it("offers email codes alone", async () => {
    await withApi(async (api) => {
      const methods = () =>
        dispatch(api.runtime, {
          method: "GET",
          path: "/v1/public/dashboard-sign-in-methods",
          headers: {},
        });
      expect((await methods()).body).toEqual({ methods: ["email", "google"] });
      delete process.env.GOOGLE_CLIENT_SECRET;
      expect((await methods()).body).toEqual({ methods: ["email"] });
    });
    await withApi(async (api) => {
      expect(await (await api.request("/oauth/login")).text()).not.toContain("Google");
      const refused = await api.request("/api/auth/sign-in/social", {
        host: dash,
        body: dashboardBody,
      });
      expect(refused.status).toBe(404);
    });
  });
});

it("only takes the Google steps for the dashboard's own host", () => {
  const is = (path: string, forwardedHost: string | undefined, web = DASH) =>
    isDashboardGoogleRequest(web, { path, forwardedHost });
  expect(is(CALLBACK, "Dash.Example.com")).toBe(true);
  expect(is(CALLBACK, "dash.example.com, admin.internal:3000")).toBe(true);
  expect(is(CALLBACK, "localhost:3000", "http://localhost:3000")).toBe(true);
  expect(is(CALLBACK, undefined)).toBe(false);
  expect(is("/api/auth/oauth2/authorize", dash)).toBe(false);
  expect(is("/api/auth/sign-in/email-otp", dash)).toBe(false);
});
