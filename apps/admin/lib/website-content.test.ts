import { afterEach, describe, expect, it } from "bun:test";
import { DraftConflictError } from "./draft-saves";
import { websiteErrorMessage, websiteRequest } from "./website-content";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(respond: () => Response) {
  globalThis.fetch = (async () => respond()) as unknown as typeof fetch;
}

describe("websiteRequest", () => {
  it("names the school, whichever school is active in another tab", async () => {
    let headers: Headers | undefined;
    globalThis.fetch = (async (_path: string, init?: RequestInit) => {
      headers = new Headers(init?.headers);
      return Response.json({});
    }) as unknown as typeof fetch;
    await websiteRequest("sch_1", "/x", { method: "PATCH", body: "{}" });
    expect(headers?.get("x-school-id")).toBe("sch_1");
    expect(headers?.get("content-type")).toBe("application/json");
  });
});

describe("websiteRequest errors", () => {
  it("says in plain words that content is too long to save", async () => {
    answer(() =>
      Response.json(
        {
          code: "validation_failed",
          message: "The request body is too large.",
          details: { reason: "body_too_large" },
        },
        { status: 413 },
      ),
    );
    await expect(websiteRequest("sch_1", "/x")).rejects.toThrow(
      "This is too long to save. Shorten it or split it in two.",
    );
  });

  it("says the server couldn't be reached", async () => {
    answer(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(websiteRequest("sch_1", "/x")).rejects.toThrow(
      "Couldn't reach the server.",
    );
  });

  it("tells a draft changed elsewhere from other conflicts", async () => {
    answer(() =>
      Response.json(
        {
          code: "conflict",
          message: "Conflict",
          details: { reason: "content_version_mismatch", contentVersion: 4 },
        },
        { status: 409 },
      ),
    );
    await expect(websiteRequest("sch_1", "/x")).rejects.toBeInstanceOf(
      DraftConflictError,
    );
    answer(() =>
      Response.json({ message: "Taken", details: { reason: "slug_taken" } }, { status: 409 }),
    );
    await expect(websiteRequest("sch_1", "/x")).rejects.not.toBeInstanceOf(
      DraftConflictError,
    );
  });

  it("shows the API's own message otherwise", async () => {
    answer(() => Response.json({ message: "This URL is taken." }, { status: 409 }));
    await expect(websiteRequest("sch_1", "/x")).rejects.toThrow("This URL is taken.");
    answer(() => new Response("", { status: 500 }));
    await expect(websiteRequest("sch_1", "/x")).rejects.toThrow(
      "Unable to save website content.",
    );
  });
});

describe("websiteErrorMessage", () => {
  it("says that an empty post can't be published (#1346)", () => {
    expect(
      websiteErrorMessage({
        message: "The request conflicts with current state.",
        details: { reason: "blog_content_required" },
      }),
    ).toBe("This post is empty. Write something before you publish it.");
  });

  it("falls back to the server's message, then to its own", () => {
    expect(websiteErrorMessage({ message: "Not found" })).toBe("Not found");
    expect(websiteErrorMessage(null)).toBe("Unable to save website content.");
  });
});
