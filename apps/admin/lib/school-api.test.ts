import { afterEach, describe, expect, it } from "bun:test";
import { loadSelectedSchool, schoolRequest } from "./school-api";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(respond: (path: string, init?: RequestInit) => Response) {
  globalThis.fetch = (async (path: string, init?: RequestInit) =>
    respond(path, init)) as unknown as typeof fetch;
}

describe("loadSelectedSchool", () => {
  it("is the active school, or the first one when none is marked", async () => {
    answer(() => Response.json({ items: [{ id: "a" }, { id: "b", selected: true }] }));
    expect((await loadSelectedSchool()).id).toBe("b");
    answer(() => Response.json({ items: [{ id: "a" }, { id: "b" }] }));
    expect((await loadSelectedSchool()).id).toBe("a");
  });

  it("fails without a school, or when the list can't be read", async () => {
    answer(() => Response.json({ items: [] }));
    await expect(loadSelectedSchool()).rejects.toThrow("Create a school first.");
    answer(() => new Response("", { status: 500 }));
    await expect(loadSelectedSchool()).rejects.toThrow(
      "Unable to load the active school.",
    );
  });
});

describe("schoolRequest", () => {
  it("creates content in the named school", async () => {
    let school: string | null = null;
    answer((_path, init) => {
      school = new Headers(init?.headers).get("x-school-id");
      return Response.json({ id: "p1" });
    });
    await schoolRequest("sch_a", "/api/v1/school/website/pages", {
      method: "POST",
      body: { name: "About" },
    });
    expect(school).toBe("sch_a");
  });
});
