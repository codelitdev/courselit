import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { NextRequest } from "next/server";
import { DEV_SCHOOL_COOKIE, schoolHostCache } from "./lib/school-resolution";
import { proxy } from "./proxy";

const originalFetch = globalThis.fetch;

type ResolveHandler = (host: string) => Response;

function mockResolveHost(handler: ResolveHandler) {
  const calls: string[] = [];
  globalThis.fetch = mock(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/v1/public/resolve-host") {
      const host = url.searchParams.get("host") ?? "";
      calls.push(host);
      return handler(host);
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return calls;
}

function resolved(schoolId: string) {
  return new Response(JSON.stringify({ schoolId, subdomain: "acme", name: "Acme" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  schoolHostCache.clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  schoolHostCache.clear();
});

describe("storefront proxy", () => {
  it("shows a neutral offline page for a school that isn't live, without its site", async () => {
    mockResolveHost(
      () =>
        new Response(
          JSON.stringify({ schoolId: "sch_offline", subdomain: "acme", name: "Acme", offline: true }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const response = await proxy(
      new NextRequest("http://acme.courselit.app/products", {
        headers: { host: "acme.courselit.app" },
      }),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(await response.text()).toContain("This site isn't available.");
  });

  it("lets only this site frame a learner's own pages", async () => {
    mockResolveHost(() => resolved("sch_123"));
    const headersOf = async (path: string) =>
      (
        await proxy(
          new NextRequest(`http://acme.courselit.app${path}`, {
            headers: { host: "acme.courselit.app" },
          }),
        )
      ).headers;
    for (const path of ["/dashboard", "/dashboard/account", "/checkout?session=x", "/login"]) {
      const headers = await headersOf(path);
      expect(headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
      expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
    }
    // Schools embed their public pages in their other sites.
    for (const path of ["/", "/products", "/course/intro/prd_1", "/dashboards"]) {
      const headers = await headersOf(path);
      expect(headers.get("content-security-policy")).toBeNull();
      expect(headers.get("x-frame-options")).toBeNull();
    }
  });

  it("blocks direct requests to internal /schools routes with 404", async () => {
    const response = await proxy(new NextRequest("http://localhost:3002/schools/sch_123"));
    expect(response.status).toBe(404);
  });

  it("resolves a known host and internally rewrites to /schools/[schoolId]", async () => {
    const calls = mockResolveHost((host) =>
      host === "acme.courselit.app" ? resolved("sch_test_abc") : new Response(null, { status: 404 }),
    );
    const request = new NextRequest("http://acme.courselit.app/products", {
      headers: { host: "Acme.CourseLit.app:443", "x-school-id": "sch_attacker" },
    });
    const response = await proxy(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toContain(
      "/schools/sch_test_abc/products",
    );
    expect(response.headers.get("x-school-id")).toBe("sch_test_abc");
    expect(response.headers.get("x-middleware-request-x-school-id")).toBe("sch_test_abc");
    expect(calls).toEqual(["acme.courselit.app"]);
  });

  it("sends a one-click unsubscribe POST to the API, and shows the page on GET", async () => {
    mockResolveHost(() => resolved("sch_123"));
    const post = await proxy(
      new NextRequest("http://acme.courselit.app/unsubscribe/u1.abc.all.sig", {
        method: "POST",
        headers: {
          host: "acme.courselit.app",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "List-Unsubscribe=One-Click",
      }),
    );
    expect(new URL(post.headers.get("x-middleware-rewrite")!).pathname).toBe(
      "/api/v1/public/sch_123/notification-emails/unsubscribe/u1.abc.all.sig",
    );
    const get = await proxy(
      new NextRequest("http://acme.courselit.app/unsubscribe/u1.abc.all.sig", {
        headers: { host: "acme.courselit.app" },
      }),
    );
    expect(new URL(get.headers.get("x-middleware-rewrite")!).pathname).toBe(
      "/schools/sch_123/unsubscribe/u1.abc.all.sig",
    );
  });

  it("sends a default subdomain to the custom domain, keeping path and query", async () => {
    mockResolveHost(() =>
      Response.json({
        schoolId: "sch_123",
        subdomain: "acme",
        name: "Acme",
        offline: false,
        canonicalOrigin: "https://learn.example.com",
        redirect: true,
      }),
    );
    const visit = (path: string, method = "GET") =>
      proxy(
        new NextRequest(`http://acme.courselit.app${path}`, {
          method,
          headers: { host: "acme.courselit.app" },
        }),
      );

    const response = await visit("/products/caf%C3%A9?coupon=SAVE10&x=a%26b");
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(
      "https://learn.example.com/products/caf%C3%A9?coupon=SAVE10&x=a%26b",
    );
    // Without a limit, browsers would keep it after the setting is turned off.
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");

    const doubleSlash = await visit("//evil.example/x");
    expect(new URL(doubleSlash.headers.get("location")!).host).toBe("learn.example.com");

    // Mail providers don't follow a redirect for a one-click unsubscribe.
    const unsubscribe = await visit("/unsubscribe/u1.abc.all.sig", "POST");
    expect(unsubscribe.headers.get("location")).toBeNull();
    expect(unsubscribe.headers.get("x-middleware-rewrite")).toContain(
      "/notification-emails/unsubscribe/u1.abc.all.sig",
    );
  });

  it("keeps a second address out of search results while it serves the site", async () => {
    mockResolveHost((host) =>
      Response.json({
        schoolId: "sch_123",
        subdomain: "acme",
        name: "Acme",
        offline: false,
        canonicalOrigin:
          host === "acme.courselit.app" ? "https://learn.example.com" : null,
        redirect: false,
      }),
    );
    const visit = (host: string) =>
      proxy(new NextRequest(`http://${host}/products`, { headers: { host } }));

    const second = await visit("acme.courselit.app");
    expect(second.status).toBe(200);
    expect(second.headers.get("x-middleware-rewrite")).toContain("/schools/sch_123/products");
    expect(second.headers.get("x-robots-tag")).toBe("noindex");
    expect((await visit("learn.example.com")).headers.get("x-robots-tag")).toBeNull();
  });

  it("asks the API once when several visitors arrive on an uncached host", async () => {
    const calls = mockResolveHost(() => resolved("sch_123"));
    const visit = () =>
      proxy(
        new NextRequest("http://busy.courselit.app/", {
          headers: { host: "busy.courselit.app" },
        }),
      );
    const responses = await Promise.all([visit(), visit(), visit()]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(calls).toEqual(["busy.courselit.app"]);
  });

  it("serves a sales page from the cache unless its address has a query", async () => {
    mockResolveHost(() => resolved("sch_123"));
    const rewrite = async (path: string) => {
      const response = await proxy(
        new NextRequest(`http://acme.courselit.app${path}`, {
          headers: { host: "acme.courselit.app" },
        }),
      );
      return new URL(response.headers.get("x-middleware-rewrite")!);
    };
    expect((await rewrite("/p/course")).pathname).toBe("/schools/sch_123/p/course");
    const tagged = await rewrite("/p/course?utm_source=mail");
    expect(tagged.pathname).toBe("/schools/sch_123/p/course/with-query");
    expect(tagged.search).toBe("?utm_source=mail");
    expect((await rewrite("/products?x=1")).pathname).toBe("/schools/sch_123/products");
  });

  it("caches host resolution", async () => {
    const calls = mockResolveHost(() => resolved("sch_cached"));
    for (let i = 0; i < 3; i += 1) {
      const response = await proxy(
        new NextRequest("http://cached.courselit.app/", {
          headers: { host: "cached.courselit.app" },
        }),
      );
      expect(response.status).toBe(200);
    }
    expect(calls).toEqual(["cached.courselit.app"]);
  });

  it("resolves *.localhost hosts through resolve-host", async () => {
    const calls = mockResolveHost((host) =>
      host === "acme.localhost" ? resolved("sch_local") : new Response(null, { status: 404 }),
    );
    const response = await proxy(
      new NextRequest("http://acme.localhost:3002/", {
        headers: { host: "acme.localhost:3002" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toEndWith("/schools/sch_local");
    expect(calls).toEqual(["acme.localhost"]);
  });

  it("returns 404 for unknown or unregistered hosts", async () => {
    mockResolveHost(() => new Response(null, { status: 404 }));
    const response = await proxy(
      new NextRequest("http://unknown.courselit.app/products", {
        headers: { host: "unknown.courselit.app" },
      }),
    );
    expect(response.status).toBe(404);
  });

  it("ignores ?school= on non-loopback hosts", async () => {
    mockResolveHost(() => new Response(null, { status: 404 }));
    const response = await proxy(
      new NextRequest("http://unknown.courselit.app/?school=sch_abc", {
        headers: { host: "unknown.courselit.app" },
      }),
    );
    expect(response.status).toBe(404);
  });

  it("returns 503 and does not cache when the API is unavailable", async () => {
    const calls = mockResolveHost(() => new Response(null, { status: 500 }));
    const request = () =>
      new NextRequest("http://acme.courselit.app/", {
        headers: { host: "acme.courselit.app" },
      });
    expect((await proxy(request())).status).toBe(503);
    expect((await proxy(request())).status).toBe(503);
    expect(calls).toHaveLength(2);
  });

  it("accepts ?school= on bare localhost and persists it in a dev cookie", async () => {
    mockResolveHost(() => new Response(null, { status: 404 }));
    const response = await proxy(
      new NextRequest("http://localhost:3002/products?school=sch_dev", {
        headers: { host: "localhost:3002" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toContain(
      "/schools/sch_dev/products",
    );
    expect(response.cookies.get(DEV_SCHOOL_COOKIE)?.value).toBe("sch_dev");
  });

  it("reads the dev cookie on later bare localhost requests", async () => {
    mockResolveHost(() => new Response(null, { status: 404 }));
    const response = await proxy(
      new NextRequest("http://localhost:3002/dashboard", {
        headers: { host: "localhost:3002", cookie: `${DEV_SCHOOL_COOKIE}=sch_dev` },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toContain(
      "/schools/sch_dev/dashboard",
    );
  });

  it("returns 404 on bare localhost without a dev school", async () => {
    mockResolveHost(() => new Response(null, { status: 404 }));
    const response = await proxy(
      new NextRequest("http://localhost:3002/", { headers: { host: "localhost:3002" } }),
    );
    expect(response.status).toBe(404);
  });

  describe("Markdown for AI agents", () => {
    const request = (path: string, accept?: string) =>
      proxy(
        new NextRequest(`http://acme.courselit.app${path}`, {
          headers: { host: "acme.courselit.app", ...(accept ? { accept } : {}) },
        }),
      );
    const rewrite = (response: Response) =>
      new URL(response.headers.get("x-middleware-rewrite") ?? "http://x/").pathname;

    it("serves `<path>.md` from the Markdown route", async () => {
      mockResolveHost(() => resolved("sch_md"));
      expect(rewrite(await request("/p/react.md"))).toBe("/schools/sch_md/agent-markdown/p/react");
      expect(rewrite(await request("/index.md"))).toBe("/schools/sch_md/agent-markdown");
    });

    it("serves Markdown to agents that ask for it, and HTML to browsers", async () => {
      mockResolveHost(() => resolved("sch_md"));
      const agent = await request("/blog/hello", "text/markdown");
      expect(rewrite(agent)).toBe("/schools/sch_md/agent-markdown/blog/hello");
      expect(agent.headers.get("vary")).toBe("Accept");
      const browser = await request(
        "/blog/hello",
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      );
      expect(rewrite(browser)).toBe("/schools/sch_md/blog/hello");
    });

    it("keeps learner-only pages and files as they are", async () => {
      mockResolveHost(() => resolved("sch_md"));
      expect(rewrite(await request("/dashboard", "text/markdown"))).toBe(
        "/schools/sch_md/dashboard",
      );
      expect(rewrite(await request("/llms.txt", "text/markdown"))).toBe(
        "/schools/sch_md/llms.txt",
      );
    });
  });
});
