import { describe, expect, it } from "bun:test";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBundle } from "@courselit/migration-bundle";
import {
  ExportError,
  exportSchool,
  pickSchool,
  type V0School,
  type V0Source,
} from "../src/migrate/export.ts";

type Doc = Record<string, unknown> & { domain?: string };

function fakeSource(
  schools: V0School[],
  data: Record<string, Doc[]>,
): V0Source & { read: string[] } {
  const read: string[] = [];
  return {
    read,
    async schools() {
      return schools;
    },
    async collections() {
      return ["domains", ...Object.keys(data)];
    },
    async domain(id) {
      const school = schools.find((item) => item.id === id);
      return school ? JSON.stringify({ _id: { $oid: id }, name: school.name }) : null;
    },
    async *documents(collection, id) {
      read.push(collection);
      for (const document of data[collection] ?? []) {
        if (document.domain === id) yield JSON.stringify(document);
      }
    },
  };
}

const school = (id: string, name: string, extra: Partial<V0School> = {}): V0School => ({
  id,
  name,
  customDomain: null,
  deleted: false,
  ...extra,
});

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExportError) return error.code;
    throw error;
  }
  throw new Error("expected an ExportError");
}

describe("pickSchool", () => {
  const schools = [
    school("a", "alpha", { customDomain: "learn.alpha.example" }),
    school("b", "beta"),
    school("c", "gone", { deleted: true }),
  ];

  it("finds a school by subdomain or custom domain, ignoring case", () => {
    expect(pickSchool(schools, "BETA").id).toBe("b");
    expect(pickSchool(schools, "learn.alpha.example").id).toBe("a");
  });

  it("takes the only live school without --school", () => {
    expect(pickSchool([schools[1]!, schools[2]!]).id).toBe("b");
  });

  it("asks for --school when there are several, and refuses deleted ones", () => {
    expect(() => pickSchool(schools)).toThrow(
      "This database has 2 schools: alpha, beta. Pick one with --school.",
    );
    expect(() => pickSchool(schools, "gone")).toThrow(ExportError);
    expect(() => pickSchool([])).toThrow("no CourseLit school");
  });
});

describe("exportSchool", () => {
  const data: Record<string, Doc[]> = {
    courses: [
      { _id: "c1", domain: "a", title: "One" },
      { _id: "c2", domain: "b", title: "Other school's" },
    ],
    users: [{ _id: "u1", domain: "a", email: "owner@example.com" }],
    widgets: [{ _id: "w1", domain: "a" }],
    sessions: [{ _id: "s1", domain: "a" }],
    apikeys: [{ _id: "k1", domain: "a" }],
  };

  it("writes only that school's documents, from every collection but sign-in state", async () => {
    const dir = await mkdtemp(join(tmpdir(), "courselit-export-"));
    const path = join(dir, "school.bundle");
    const source = fakeSource([school("a", "alpha"), school("b", "beta")], data);
    const result = await exportSchool(source, path, {
      school: "alpha",
      now: () => new Date("2026-12-19T00:00:00Z"),
    });

    expect(result.school.id).toBe("a");
    expect(source.read).toEqual(["courses", "users", "widgets"]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["school.bundle"]);

    const bundle = await readBundle(createReadStream(path));
    expect(bundle.header.source).toEqual({ domainId: "a", name: "alpha" });
    expect(bundle.header.createdAt).toBe("2026-12-19T00:00:00.000Z");
    expect(bundle.collections.get("domains")).toEqual([
      { _id: { $oid: "a" }, name: "alpha" },
    ]);
    expect(bundle.collections.get("courses")).toEqual([
      { _id: "c1", domain: "a", title: "One" },
    ]);
    expect([...bundle.collections.keys()].sort()).toEqual([
      "courses",
      "domains",
      "users",
      "widgets",
    ]);
    expect(result.collections.courses?.count).toBe(1);
  });

  it("never overwrites a file, and leaves nothing behind when it fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "courselit-export-"));
    const existing = join(dir, "taken.bundle");
    await writeFile(existing, "keep me");
    const source = fakeSource([school("a", "alpha")], data);
    expect(await code(exportSchool(source, existing))).toBe("bundle_exists");

    const failing: V0Source = {
      ...source,
      // biome-ignore lint/correctness/useYield: it fails before yielding
      async *documents() {
        throw new Error("connection lost");
      },
    };
    const path = join(dir, "school.bundle");
    await expect(exportSchool(failing, path)).rejects.toThrow("connection lost");
    expect((await readdir(dir)).sort()).toEqual(["taken.bundle"]);
  });
});
