import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { NextRequest } from "next/server";
import { DEV_SCHOOL_COOKIE, schoolHostCache } from "@/lib/school-resolution";
import { GET, POST } from "./route";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  schoolHostCache.clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  schoolHostCache.clear();
});

type Upstream = { url: string; headers: Headers };

/** Sends `path` through the storefront proxy and returns what reached the
 * API. resolve-host maps `school.example` to `sch_school` only. */
async function proxied(
  path: string,
  headers: Record<string, string>,
  url = `https://school.example/api/${path}`,
): Promise<{ status: number; upstream: Upstream | null; resolveCalls: number }> {
  let upstream: Upstream | null = null;
  let resolveCalls = 0;
  globalThis.fetch = (async (input, init) => {
    const target = new URL(typeof input === "string" ? input : input.toString());
    if (target.pathname === "/v1/public/resolve-host") {
      resolveCalls += 1;
      return target.searchParams.get("host") === "school.example"
        ? Response.json({ schoolId: "sch_school", subdomain: "school", name: "School" })
        : new Response(null, { status: 404 });
    }
    upstream = { url: target.toString(), headers: new Headers(init?.headers) };
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const host = new URL(url).host;
  const request = new NextRequest(url, { headers: { host, ...headers } });
  const response = await GET(request, {
    params: Promise.resolve({ path: path.split("/") }),
  });
  return { status: response.status, upstream, resolveCalls };
}

async function forwardedCookie(path: string, cookie: string): Promise<string | null> {
  const { status, upstream } = await proxied(path, { cookie });
  expect(status).toBe(200);
  return (upstream as Upstream | null)?.headers.get("cookie") ?? null;
}

describe("storefront API proxy cookies", () => {
  it("never forwards a CourseLit-wide session cookie", async () => {
    const cookie = [
      "courselit.session_token=session-value",
      "__Secure-courselit.session_token.0=session-chunk",
      "__Host-courselit.session_token=host-session",
      "__Host-courselit.session_data=host-data",
    ].join("; ");
    expect(await forwardedCookie("v1/learner/me", cookie)).toBeNull();
  });

  it("forwards the learner session cookie", async () => {
    const cookie = "courselit.learner.session=learner-session";

    expect(await forwardedCookie("v1/learner/me", cookie)).toBe(cookie);
  });

  it("forwards the __Host- learner session cookie under its own name", async () => {
    const cookie = "__Host-courselit.learner.session=learner-session";

    expect(await forwardedCookie("v1/learner/me", cookie)).toBe(cookie);
  });

  it("forwards only the learner cookie when platform __Host- cookies ride along", async () => {
    const learner = "__Host-courselit.learner.session=learner-session";
    const cookie = `__Host-courselit.session_token=host-session; ${learner}`;

    expect(await forwardedCookie("v1/learner/me", cookie)).toBe(learner);
  });

  it("forwards the sign-in nonce only when redeeming a ticket", async () => {
    const cookie = "__Host-courselit.login.nonce=nonce-value";
    expect(await forwardedCookie("v1/learner/me", cookie)).toBeNull();
    const { upstream } = await proxied("v1/auth/tickets/consume", { cookie });
    // The API reads the nonce by its plain name.
    expect(upstream?.headers.get("cookie")).toBe("courselit.login.nonce=nonce-value");
    expect(upstream?.headers.get("x-school-id")).toBe("sch_school");
  });

  it("redeems a ticket with the plain cookie on http localhost", async () => {
    const { upstream } = await proxied(
      "v1/auth/tickets/consume",
      { cookie: `${DEV_SCHOOL_COOKIE}=sch_dev; courselit.login.nonce=local` },
      "http://localhost:3002/api/v1/auth/tickets/consume",
    );
    expect(upstream?.headers.get("cookie")).toBe("courselit.login.nonce=local");
  });
});

describe("storefront API proxy tenancy", () => {
  it("sets x-school-id for learner routes from the request host", async () => {
    const { upstream } = await proxied("v1/learner/me", {
      "x-school-id": "sch_attacker",
      "x-tenant-id": "tenant_attacker",
      "x-forwarded-host": "other.example",
    });
    expect(upstream?.headers.get("x-school-id")).toBe("sch_school");
    expect(upstream?.headers.get("x-tenant-id")).toBeNull();
    expect(upstream?.headers.get("x-forwarded-host")).toBeNull();
  });

  it("names the request host's school for previews", async () => {
    const { upstream } = await proxied("v1/preview/products/prd_1", {
      "x-school-id": "sch_other",
      "x-preview-token": "token",
    });
    expect(upstream?.headers.get("x-school-id")).toBe("sch_school");
    expect(upstream?.headers.get("x-preview-token")).toBe("token");
  });

  it("rejects learner routes on unknown hosts", async () => {
    const { status, upstream } = await proxied(
      "v1/learner/me",
      {},
      "https://unknown.example/api/v1/learner/me",
    );
    expect(status).toBe(404);
    expect(upstream).toBeNull();
  });

  it("uses the dev school cookie for learner routes on bare localhost", async () => {
    const { upstream } = await proxied(
      "v1/learner/me",
      { cookie: `${DEV_SCHOOL_COOKIE}=sch_dev` },
      "http://localhost:3002/api/v1/learner/me",
    );
    expect(upstream?.headers.get("x-school-id")).toBe("sch_dev");
    // The dev cookie is storefront-only and never forwarded to the API.
    expect(upstream?.headers.get("cookie")).toBeNull();
  });

  it("strips tenant headers from public routes without resolving the host", async () => {
    const { upstream, resolveCalls } = await proxied("v1/public/sch_school/products", {
      "x-school-id": "sch_attacker",
      "x-forwarded-host": "other.example",
    });
    expect(upstream?.url).toEndWith("/v1/public/sch_school/products");
    expect(upstream?.headers.get("x-school-id")).toBeNull();
    expect(upstream?.headers.get("x-forwarded-host")).toBeNull();
    expect(resolveCalls).toBe(0);
  });

  it("passes X-Forwarded-For through and strips a client-sent client-IP header", async () => {
    const { upstream } = await proxied("v1/public/sch_school/products", {
      "x-forwarded-for": "6.6.6.6, 203.0.113.9",
      "x-courselit-client-ip": "6.6.6.6",
    });
    expect(upstream?.headers.get("x-forwarded-for")).toBe("6.6.6.6, 203.0.113.9");
    expect(upstream?.headers.get("x-courselit-client-ip")).toBeNull();
  });

  it("does not proxy Better Auth", async () => {
    for (const path of ["auth/get-session", "learner-auth/sign-in/email-otp"]) {
      const { status, upstream } = await proxied(path, {});
      expect(status).toBe(404);
      expect(upstream).toBeNull();
    }
  });
});

describe("storefront API proxy origin check", () => {
  async function posted(headers: Record<string, string>) {
    let reached = false;
    globalThis.fetch = (async (input) => {
      const target = new URL(typeof input === "string" ? input : input.toString());
      if (target.pathname === "/v1/public/resolve-host") {
        return Response.json({ schoolId: "sch_school", subdomain: "school", name: "School" });
      }
      reached = true;
      return Response.json({});
    }) as typeof fetch;
    const request = new NextRequest("https://school.example/api/v1/learner/me", {
      method: "POST",
      headers: { host: "school.example", "content-type": "application/json", ...headers },
      body: "{}",
    });
    const response = await POST(request, {
      params: Promise.resolve({ path: ["v1", "learner", "me"] }),
    });
    return { status: response.status, reached };
  }

  it("refuses a write another school's page sends with this school's cookie", async () => {
    const result = await posted({
      cookie: "courselit.learner.session=learner-session",
      origin: "https://other-school.example",
      "sec-fetch-site": "same-site",
    });
    expect(result).toEqual({ status: 403, reached: false });
  });

  it("forwards a write from the school's own pages", async () => {
    const result = await posted({
      origin: "https://school.example",
      "sec-fetch-site": "same-origin",
    });
    expect(result).toEqual({ status: 200, reached: true });
  });
});

describe("storefront API proxy bodies", () => {
  async function post(body: BodyInit, headers: Record<string, string> = {}) {
    let received: string | null = null;
    globalThis.fetch = (async (input, init) => {
      if (String(input).includes("/v1/public/resolve-host")) {
        return Response.json({ schoolId: "sch_school", subdomain: "s", name: "S" });
      }
      received = await new Response(init?.body as BodyInit).text();
      return Response.json({});
    }) as typeof fetch;
    const response = await POST(
      new NextRequest("https://school.example/api/v1/learner/me", {
        method: "POST",
        headers: { host: "school.example", ...headers },
        body,
      }),
      { params: Promise.resolve({ path: ["v1", "learner", "me"] }) },
    );
    return { response, received };
  }

  it("passes a body on unchanged", async () => {
    const body = JSON.stringify({ content: "नमस्ते 👋".repeat(2000) });
    const { response, received } = await post(body);
    expect(response.status).toBe(200);
    expect(received).toBe(body);
  });

  it("refuses a body over the limit, whether or not its size is declared", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    for (const { response, received } of [
      await post("{}", { "content-length": "999999999" }),
      await post(endless),
    ]) {
      expect(response.status).toBe(413);
      expect(((await response.json()) as { details: unknown }).details).toEqual({
        reason: "body_too_large",
      });
      expect(received).toBeNull();
    }
    expect(pulled).toBeLessThan(10);
  });
});

describe("storefront API proxy event streams", () => {
  /** An API whose notification stream says hello and then stays open. */
  async function openStream(use: "signal" | "cancel") {
    let released!: () => void;
    const upstreamReleased = new Promise<string>((resolve) => {
      released = () => resolve("released");
    });
    const api = Bun.serve({
      port: 0,
      idleTimeout: 0,
      fetch(request) {
        request.signal.addEventListener("abort", released);
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": connected\n\n"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    globalThis.fetch = (async (input, init) =>
      String(input).includes("/v1/public/resolve-host")
        ? Response.json({ schoolId: "sch_school", subdomain: "s", name: "S" })
        : originalFetch(`http://127.0.0.1:${api.port}/`, init)) as typeof fetch;
    const tab = new AbortController();
    try {
      const response = await Promise.race([
        GET(
          new NextRequest("https://school.example/api/v1/learner/notifications/stream", {
            headers: { host: "school.example" },
            signal: tab.signal,
          }),
          { params: Promise.resolve({ path: ["v1", "learner", "notifications", "stream"] }) },
        ),
        Bun.sleep(1000).then(() => null),
      ]);
      if (!response) return { response, first: null, end: null };
      const reader = response.body!.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      if (use === "signal") tab.abort();
      else await reader.cancel();
      const end = await Promise.race([
        upstreamReleased,
        Bun.sleep(1000).then(() => "still open"),
      ]);
      return { response, first, end };
    } finally {
      await api.stop(true);
    }
  }

  it("passes events on as they arrive", async () => {
    const { response, first } = await openStream("cancel");
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/event-stream");
    expect(response?.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(first).toBe(": connected\n\n");
  });

  it("closes the API's stream when the tab closes", async () => {
    expect((await openStream("signal")).end).toBe("released");
    expect((await openStream("cancel")).end).toBe("released");
  });
});
