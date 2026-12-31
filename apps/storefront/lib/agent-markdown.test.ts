import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { GET } from "@/app/schools/[schoolId]/agent-markdown/[[...path]]/route";
import { salesSlugForPath } from "./agent-markdown";

const originalFetch = globalThis.fetch;
const environment = process.env as Record<string, string | undefined>;
const originalNodeEnv = environment.NODE_ENV;

const product = (slug: string, privacy: "public" | "unlisted") => ({
  id: `prd_${slug}`,
  slug,
  title: slug,
  description: "",
  kind: "course",
  privacy,
  enrolled: false,
  leadMagnet: false,
  featuredImage: null,
  sections: [],
  lessons: [],
});

beforeEach(() => {
  // Reads go straight to the API: Next's cache only exists inside Next.
  environment.NODE_ENV = "development";
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/products/pilot")) return Response.json(product("pilot", "unlisted"));
    if (url.endsWith("/products/open")) return Response.json(product("open", "public"));
    if (url.endsWith("/site/pages?slug=p")) {
      return Response.json({ name: "Press", slug: "p", layout: [], title: null });
    }
    if (url.endsWith("/plans")) return Response.json({ items: [] });
    return Response.json({ code: "not_found" }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  environment.NODE_ENV = originalNodeEnv;
  globalThis.fetch = originalFetch;
});

const get = (...path: string[]) =>
  GET(new Request("http://school.test"), {
    params: Promise.resolve({ schoolId: "sch_1", path }),
  });

describe("Markdown of a product's sales page (#1396)", () => {
  it("tells search engines not to list an unlisted product", async () => {
    for (const path of [["p", "pilot"], ["pilot"]]) {
      const response = await get(...path);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });

  it("sends no such header for a listed product or a missing page", async () => {
    const listed = await get("p", "open");
    expect(listed.status).toBe(200);
    expect(listed.headers.get("x-robots-tag")).toBeNull();
    const missing = await get("p", "gone");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-robots-tag")).toBeNull();
  });

  it("knows which paths can be a sales page", () => {
    expect(salesSlugForPath("/p/my%20course")).toBe("my course");
    expect(salesSlugForPath("/my-course")).toBe("my-course");
    for (const path of ["/", "/blog", "/products", "/blog/post", "/p/a/b"]) {
      expect(salesSlugForPath(path)).toBeNull();
    }
  });

  it("still serves a site page whose address is /p", async () => {
    const response = await get("p");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Press");
  });
});
