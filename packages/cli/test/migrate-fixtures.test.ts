/**
 * The export over the made-up 0.74 databases
 * (`@courselit/migration-bundle/fixtures`). apps/api moves the same bundles.
 */
import { describe, expect, it } from "bun:test";
import { createReadStream } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bundle, readBundle } from "@courselit/migration-bundle";
import {
  fixtureBundle,
  fixtureSource,
  migrationsSkipped,
  multiTenant,
  singleTenant,
  type V0Database,
} from "@courselit/migration-bundle/fixtures";
import { ExportError, exportSchool, NOT_EXPORTED } from "../src/migrate/export.ts";

async function exported(database: V0Database, school?: string): Promise<Bundle> {
  const dir = await mkdtemp(join(tmpdir(), "courselit-fixture-"));
  const path = join(dir, "school.bundle");
  await exportSchool(fixtureSource(database), path, { school, now: () => new Date("2026-12-22T00:00:00.000Z") });
  return readBundle(createReadStream(path));
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExportError) return error.code;
    throw error;
  }
  throw new Error("expected an ExportError");
}

const documents = (bundle: Bundle) => [...bundle.collections.values()].flat();

describe("the export of the made-up 0.74 databases", () => {
  it("takes a self-hosted 0.74's only school, without sign-in state", async () => {
    const bundle = await exported(singleTenant);

    expect(bundle.header.source.name).toBe("brushstrokes");
    const expected = await fixtureBundle(singleTenant, "brushstrokes", { omit: NOT_EXPORTED });
    expect([...bundle.collections]).toEqual([...expected.collections]);
    for (const name of ["sessions", "accounts", "apikeys"]) expect(bundle.collections.has(name)).toBe(false);
    const text = JSON.stringify(documents(bundle));
    for (const secret of ["session-token", "access-token", "refresh-token", "api-key-secret"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("takes one school of a hosted 0.74, and nothing of the others", async () => {
    expect(await code(exported(multiTenant))).toBe("school_required");
    // A deleted school can't be moved.
    expect(await code(exported(multiTenant, "closed-school"))).toBe("school_not_found");

    const bundle = await exported(multiTenant, "learn.riverside.example.test");
    expect(bundle.header.source.name).toBe("riverside-yoga");
    const domainId = bundle.header.source.domainId;
    const all = documents(bundle) as Array<{ _id?: { $oid: string }; domain?: { $oid: string } }>;
    expect(all.every((document) => (document.domain?.$oid ?? document._id?.$oid) === domainId)).toBe(true);
    // The hosted platform's own records belong to no school.
    expect(bundle.collections.has("customers")).toBe(false);
    expect(bundle.collections.has("subscribers")).toBe(false);
    expect(JSON.stringify(all)).not.toContain("brushstrokes");
  });

  it("takes a school that skipped 0.74's data migrations as it is", async () => {
    const bundle = await exported(migrationsSkipped);

    const expected = await fixtureBundle(migrationsSkipped, "brushstrokes", { omit: NOT_EXPORTED });
    expect([...bundle.collections]).toEqual([...expected.collections]);
    expect(bundle.collections.get("purchases")).toHaveLength(2);
    expect(bundle.collections.has("invoices")).toBe(false);
  });
});
