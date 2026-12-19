import { describe, expect, it } from "bun:test";
import { PassThrough, Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { BUNDLE_FORMAT, BundleError, createBundleWriter, readBundle } from "./index.ts";

const header = {
  createdAt: "2026-12-19T00:00:00.000Z",
  writtenBy: "0.0.0-test",
  source: { domainId: "d1", name: "school" },
};

async function write(documents: Array<[string, unknown]>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (chunk: Buffer) => chunks.push(chunk));
  const writer = createBundleWriter(out, header);
  for (const [collection, document] of documents) {
    await writer.add(collection, JSON.stringify(document));
  }
  await writer.finish();
  return Buffer.concat(chunks);
}

async function failure(bytes: Buffer): Promise<string> {
  try {
    await readBundle(Readable.from([bytes]));
  } catch (error) {
    if (error instanceof BundleError) return error.code;
    throw error;
  }
  throw new Error("expected the bundle to be refused");
}

function lines(bytes: Buffer): string[] {
  return gunzipSync(bytes).toString("utf8").trimEnd().split("\n");
}

describe("migration bundle", () => {
  it("reads back what was written, per collection and in order", async () => {
    const bytes = await write([
      ["domains", { _id: { $oid: "d1" }, name: "school" }],
      [
        "courses",
        { _id: { $oid: "c1" }, createdAt: { $date: "2025-01-01T00:00:00Z" } },
      ],
      ["courses", { _id: { $oid: "c2" }, title: "Ünïcode ✓" }],
    ]);
    const bundle = await readBundle(Readable.from([bytes]));
    expect(bundle.header).toMatchObject({
      format: BUNDLE_FORMAT,
      version: 1,
      ...header,
    });
    expect(bundle.collections.get("courses")).toEqual([
      { _id: { $oid: "c1" }, createdAt: { $date: "2025-01-01T00:00:00Z" } },
      { _id: { $oid: "c2" }, title: "Ünïcode ✓" },
    ]);
    expect(bundle.summary.domains?.count).toBe(1);
    expect(bundle.summary.courses?.count).toBe(2);
  });

  it("writes an empty bundle with a header and an end", async () => {
    const bundle = await readBundle(Readable.from([await write([])]));
    expect(bundle.collections.size).toBe(0);
  });

  it("refuses a bundle that was cut short", async () => {
    const all = lines(await write([["users", { _id: "u1" }]]));
    expect(await failure(gzipSync(all.slice(0, -1).join("\n")))).toBe(
      "bundle_truncated",
    );
  });

  it("refuses a changed document", async () => {
    const all = lines(await write([["users", { _id: "u1", email: "a@example.com" }]]));
    all[1] = all[1]!.replace("a@example.com", "b@example.com");
    expect(await failure(gzipSync(all.join("\n")))).toBe("bundle_checksum_mismatch");
  });

  it("refuses a removed document", async () => {
    const all = lines(
      await write([
        ["users", { _id: "u1" }],
        ["users", { _id: "u2" }],
      ]),
    );
    all.splice(1, 1);
    expect(await failure(gzipSync(all.join("\n")))).toBe("bundle_checksum_mismatch");
  });

  it("refuses another format version, and files that aren't bundles", async () => {
    const all = lines(await write([]));
    all[0] = all[0]!.replace('"version":1', '"version":99');
    expect(await failure(gzipSync(all.join("\n")))).toBe("bundle_version_unsupported");
    expect(await failure(gzipSync('{"hello":"world"}\n'))).toBe("bundle_unknown");
    expect(await failure(Buffer.from("not gzip at all"))).toBe("bundle_corrupt");
    expect(await failure(gzipSync(""))).toBe("bundle_unknown");
  });
});
