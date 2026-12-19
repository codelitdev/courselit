import { describe, expect, it } from "bun:test";
import { handleRevalidateRequest } from "./school-cache-revalidation";

function call(init: {
  secret?: string;
  auth?: string;
  body?: unknown;
}): Promise<{ response: Response; tags: string[]; hosts: string[] }> {
  const tags: string[] = [];
  const hosts: string[] = [];
  const request = new Request("http://storefront:3001/api/internal/revalidate", {
    method: "POST",
    headers: init.auth ? { authorization: init.auth } : {},
    body: JSON.stringify(init.body ?? { schoolId: "sch_school" }),
  });
  return handleRevalidateRequest(request, {
    secret: init.secret,
    revalidate: (tag) => tags.push(tag),
    forgetSchool: (schoolId) => hosts.push(schoolId),
  }).then((response) => ({ response, tags, hosts }));
}

describe("storefront cache revalidation route", () => {
  it("clears the school's cached data and host lookups for the API", async () => {
    const { response, tags, hosts } = await call({
      secret: "s3cret",
      auth: "Bearer s3cret",
    });
    expect(response.status).toBe(204);
    expect(tags).toEqual(["school-sch_school"]);
    expect(hosts).toEqual(["sch_school"]);
  });

  it("doesn't exist without a configured secret", async () => {
    const { response, tags } = await call({ secret: "", auth: "Bearer " });
    expect(response.status).toBe(404);
    expect(tags).toEqual([]);
  });

  it("refuses a wrong or missing secret", async () => {
    for (const auth of [undefined, "Bearer nope", "s3cret", "Bearer s3cret2"]) {
      const { response, tags } = await call({ secret: "s3cret", auth });
      expect(response.status).toBe(401);
      expect(tags).toEqual([]);
    }
  });

  it("refuses a malformed school id", async () => {
    const { response, tags } = await call({
      secret: "s3cret",
      auth: "Bearer s3cret",
      body: { schoolId: "../other" },
    });
    expect(response.status).toBe(400);
    expect(tags).toEqual([]);
  });
});

describe("school host cache", () => {
  it("forgets every host of one school and keeps the others", async () => {
    const { schoolHostCache } = await import("./school-resolution");
    schoolHostCache.clear();
    const a = { schoolId: "sch_a", subdomain: "a", name: "A" };
    const b = { schoolId: "sch_b", subdomain: "b", name: "B" };
    schoolHostCache.set("a.example", a);
    schoolHostCache.set("www.a-school.com", a);
    schoolHostCache.set("b.example", b);
    schoolHostCache.set("unknown.example", null);
    schoolHostCache.deleteSchool("sch_a");
    expect(schoolHostCache.get("a.example")).toBeUndefined();
    expect(schoolHostCache.get("www.a-school.com")).toBeUndefined();
    expect(schoolHostCache.get("b.example")).toEqual(b);
    expect(schoolHostCache.get("unknown.example")).toBeNull();
    schoolHostCache.clear();
  });
});

describe("in-flight reads after a change", () => {
  it("are dropped for the changed school only, so later visitors read afresh", async () => {
    const { forgetSchoolReadsInFlight, shareInFlight } = await import(
      "./public-api-json"
    );
    const inFlight = new Map<string, Promise<unknown>>();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = shareInFlight(
      "http://api/v1/public/sch_a/site/settings",
      () => gate.then(() => "old"),
      inFlight,
    );
    shareInFlight(
      "http://api/v1/public/sch_b/site/settings",
      () => gate.then(() => "b"),
      inFlight,
    );
    forgetSchoolReadsInFlight("sch_a", inFlight, new Map());
    const after = shareInFlight(
      "http://api/v1/public/sch_a/site/settings",
      async () => "new",
      inFlight,
    );
    expect(await after).toBe("new");
    expect(inFlight.has("http://api/v1/public/sch_b/site/settings")).toBe(true);
    release();
    expect(await before).toBe("old");
  });
});

describe("a cache fill that a save overtakes", () => {
  it("reads again, so the old answer is not cached as fresh", async () => {
    const { forgetSchoolReadsInFlight, readUnchangedBySave } = await import(
      "./public-api-json"
    );
    const generations = new Map<string, number>();
    const answers = ["old", "new"];
    let reads = 0;
    const value = await readUnchangedBySave(
      "sch_a",
      async () => {
        const answer = answers[reads++];
        // The save lands while the first read is still out.
        if (reads === 1) forgetSchoolReadsInFlight("sch_a", new Map(), generations);
        return answer;
      },
      generations,
    );
    expect(value).toBe("new");
    expect(reads).toBe(2);
  });

  it("reads once when no save lands, and ignores other schools' saves", async () => {
    const { forgetSchoolReadsInFlight, readUnchangedBySave } = await import(
      "./public-api-json"
    );
    const generations = new Map<string, number>();
    let reads = 0;
    const value = await readUnchangedBySave(
      "sch_a",
      async () => {
        reads++;
        forgetSchoolReadsInFlight("sch_b", new Map(), generations);
        return "a";
      },
      generations,
    );
    expect(value).toBe("a");
    expect(reads).toBe(1);
  });

  it("gives up after the last attempt and uses that answer", async () => {
    const { forgetSchoolReadsInFlight, readUnchangedBySave } = await import(
      "./public-api-json"
    );
    const generations = new Map<string, number>();
    let reads = 0;
    const value = await readUnchangedBySave(
      "sch_a",
      async () => {
        reads++;
        forgetSchoolReadsInFlight("sch_a", new Map(), generations);
        return reads;
      },
      generations,
      3,
    );
    expect(value).toBe(3);
    expect(reads).toBe(3);
  });
});
