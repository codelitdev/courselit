import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { NextRequest } from "next/server";
import { schoolHostCache } from "@/lib/school-resolution";
import { GET } from "./route";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  schoolHostCache.clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  schoolHostCache.clear();
});

/** Requests SCORM content and returns the cookie the media lookup sent to the API. */
async function mediaLookupCookie(cookie: string): Promise<string | null> {
  let sent: string | null = null;
  globalThis.fetch = (async (input, init) => {
    const target = new URL(typeof input === "string" ? input : input.toString());
    if (target.pathname === "/v1/public/resolve-host") {
      return Response.json({ schoolId: "sch_school", subdomain: "school", name: "School" });
    }
    sent = new Headers(init?.headers).get("cookie");
    // Stop after the media lookup: the package itself is not under test.
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const request = new NextRequest("https://school.example/api/scorm/x", {
    headers: { host: "school.example", cookie },
  });
  await GET(request, {
    params: Promise.resolve({ productId: "p1", lessonId: "l1", path: ["index.html"] }),
  });
  return sent;
}

describe("SCORM content learner cookie", () => {
  it("forwards the plain learner cookie", async () => {
    expect(await mediaLookupCookie("courselit.learner.session=abc")).toBe(
      "courselit.learner.session=abc",
    );
  });

  it("forwards the __Host- learner cookie under its own name", async () => {
    expect(await mediaLookupCookie("__Host-courselit.learner.session=abc")).toBe(
      "__Host-courselit.learner.session=abc",
    );
  });

  it("prefers the __Host- cookie when both are present", async () => {
    expect(
      await mediaLookupCookie(
        "courselit.learner.session=plain; __Host-courselit.learner.session=host",
      ),
    ).toBe("__Host-courselit.learner.session=host");
  });

  it("never forwards platform session cookies", async () => {
    expect(await mediaLookupCookie("__Host-courselit.session_token=x")).toBeNull();
  });
});

describe("SCORM content lesson type", () => {
  /** Whether the route goes on to download the lesson's package. */
  async function opensPackage(lessonType?: string) {
    let downloaded = false;
    const id = `med_test_${crypto.randomUUID()}`;
    globalThis.fetch = (async (input) => {
      const target = new URL(input.toString());
      if (target.pathname === "/v1/public/resolve-host") {
        return Response.json({ schoolId: "sch_school", subdomain: "s", name: "S" });
      }
      if (target.pathname.endsWith("/media")) {
        return Response.json({
          id,
          url: "https://cdn.example/package.zip",
          fileName: "package.zip",
          ...(lessonType ? { lessonType } : {}),
        });
      }
      downloaded = true;
      return new Response(null, { status: 500 });
    }) as typeof fetch;
    const response = await GET(
      new NextRequest("https://school.example/api/scorm/x", {
        headers: { host: "school.example" },
      }),
      { params: Promise.resolve({ productId: "p1", lessonId: "l1", path: ["index.html"] }) },
    );
    return { downloaded, status: response.status };
  }

  it("serves package files for SCORM lessons only", async () => {
    expect(await opensPackage("file")).toEqual({ downloaded: false, status: 404 });
    expect(await opensPackage("page")).toEqual({ downloaded: false, status: 404 });
    expect((await opensPackage("scorm")).downloaded).toBe(true);
    // An API of the previous version doesn't say the lesson's type.
    expect((await opensPackage()).downloaded).toBe(true);
  });
});

describe("SCORM content byte ranges", () => {
  const mediaId = `med_test_${crypto.randomUUID()}`;
  const packageDir = path.join(
    process.env.SCORM_CACHE_DIR?.trim() || path.join(os.tmpdir(), "courselit-scorm"),
    mediaId,
  );

  beforeEach(async () => {
    await mkdir(path.join(packageDir, "media"), { recursive: true });
    await writeFile(path.join(packageDir, "media", "Intro.mp4"), "0123456789");
    await writeFile(path.join(packageDir, ".extracted"), "");
  });

  afterEach(() => rm(packageDir, { recursive: true, force: true }));

  async function video(headers: Record<string, string> = {}, mediaStatus = 200) {
    globalThis.fetch = (async (input) =>
      new URL(input.toString()).pathname === "/v1/public/resolve-host"
        ? Response.json({ schoolId: "sch_school", subdomain: "s", name: "S" })
        : Response.json(
            { id: mediaId, url: "https://cdn.example/p.zip", lessonType: "scorm" },
            { status: mediaStatus },
          )) as typeof fetch;
    const response = await GET(
      new NextRequest("https://school.example/api/scorm/x", {
        headers: { host: "school.example", ...headers },
      }),
      {
        params: Promise.resolve({
          productId: "p1",
          lessonId: "l1",
          path: ["media", "intro.mp4"],
        }),
      },
    );
    return {
      status: response.status,
      range: response.headers.get("content-range"),
      length: response.headers.get("content-length"),
      type: response.headers.get("content-type"),
      accepts: response.headers.get("accept-ranges"),
      body: await response.text(),
    };
  }

  it("serves the whole file, and says ranges work", async () => {
    expect(await video()).toEqual({
      status: 200,
      range: null,
      length: "10",
      type: "video/mp4",
      accepts: "bytes",
      body: "0123456789",
    });
  });

  it("serves one range as 206", async () => {
    expect(await video({ range: "bytes=2-5" })).toEqual({
      status: 206,
      range: "bytes 2-5/10",
      length: "4",
      type: "video/mp4",
      accepts: "bytes",
      body: "2345",
    });
    expect((await video({ range: "bytes=0-" })).body).toBe("0123456789");
    expect((await video({ range: "bytes=-3" })).body).toBe("789");
  });

  it("answers 416 with the size for a range past the end", async () => {
    expect(await video({ range: "bytes=10-" })).toMatchObject({
      status: 416,
      range: "bytes */10",
      body: "",
    });
  });

  it("serves the whole file when a condition on the range can't be checked", async () => {
    const response = await video({ range: "bytes=2-5", "if-range": '"tag"' });
    expect(response).toMatchObject({ status: 200, body: "0123456789" });
  });

  it("checks access before looking at the range", async () => {
    expect((await video({ range: "bytes=2-5" }, 403)).status).toBe(404);
  });
});

describe("SCORM content media lookups", () => {
  const cacheRoot =
    process.env.SCORM_CACHE_DIR?.trim() || path.join(os.tmpdir(), "courselit-scorm");
  let mediaId = "";

  beforeEach(() => {
    mediaId = `med_test_${crypto.randomUUID()}`;
  });
  afterEach(() => rm(path.join(cacheRoot, mediaId), { recursive: true, force: true }));

  /** A school whose API answers access checks and fresh links separately. */
  function serve({ access = 200, link = 200, linkId = mediaId } = {}) {
    const calls = { access: 0, link: 0, download: 0 };
    const zip = zipSync({ "index.html": strToU8("start"), "a.js": strToU8("a") });
    globalThis.fetch = (async (input) => {
      const target = new URL(input.toString());
      if (target.pathname === "/v1/public/resolve-host") {
        return Response.json({ schoolId: "sch_school", subdomain: "s", name: "S" });
      }
      if (target.pathname.endsWith("/media")) {
        const stored = target.searchParams.get("stored") === "true";
        calls[stored ? "access" : "link"] += 1;
        return Response.json(
          {
            id: stored ? mediaId : linkId,
            url: stored ? "https://cdn.example/expired.zip" : "https://cdn.example/fresh.zip",
            lessonType: "scorm",
          },
          { status: stored ? access : link },
        );
      }
      calls.download += 1;
      return target.pathname === "/fresh.zip"
        ? new Response(zip)
        : new Response(null, { status: 403 });
    }) as typeof fetch;
    return calls;
  }

  const open = (file: string) =>
    GET(
      new NextRequest("https://school.example/api/scorm/x", {
        headers: { host: "school.example" },
      }),
      { params: Promise.resolve({ productId: "p1", lessonId: "l1", path: [file] }) },
    );

  it("asks for a download link once, and checks access for every file", async () => {
    const calls = serve();
    const first = await Promise.all(["index.html", "a.js", "a.js"].map(open));
    expect(first.map((response) => response.status)).toEqual([200, 200, 200]);
    for (let index = 0; index < 5; index += 1) {
      expect(await (await open("index.html")).text()).toBe("start");
    }
    expect(calls).toEqual({ access: 8, link: 1, download: 1 });
  });

  it("keeps an unpacked package closed to people without access", async () => {
    serve();
    expect((await open("index.html")).status).toBe(200);
    serve({ access: 403 });
    expect((await open("index.html")).status).toBe(404);
  });

  it("keeps serving an unpacked package while the media service is unavailable", async () => {
    serve();
    await open("index.html");
    serve({ link: 500 });
    expect((await open("a.js")).status).toBe(200);
  });

  it("answers 503 when the package can't be read for now, then recovers", async () => {
    serve({ link: 500 });
    expect((await open("index.html")).status).toBe(503);
    // Requests waiting for the one that unpacks don't outlast its failure.
    const together = await Promise.all(["index.html", "a.js"].map(open));
    expect(together.map((response) => response.status)).toEqual([503, 503]);
    serve({ access: 429 });
    expect((await open("index.html")).status).toBe(503);
    serve({ linkId: "med_replaced" });
    expect((await open("index.html")).status).toBe(503);
    serve();
    expect((await open("index.html")).status).toBe(200);
  });
});
