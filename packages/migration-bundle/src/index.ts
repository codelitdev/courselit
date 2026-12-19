/**
 * The bundle that moves one school from CourseLit v0 (MongoDB) to 1.0
 * (docs/cli.md, section 4.2). `npx courselit migrate` writes it on the host,
 * and `courselit-internal import` reads it inside the API image, so both
 * sides share this file.
 *
 * Format 1 is gzip-compressed JSON lines:
 *
 * 1. A header: `{"format":"courselit-v0-bundle","version":1,...}`.
 * 2. One line per document: `{"c":"<collection>","d":<document>}`, the
 *    document in relaxed Extended JSON (`{"$oid":…}`, `{"$date":…}`), the
 *    shape the importers read.
 * 3. A trailer with each collection's count and SHA-256, over its lines.
 *    A bundle without one was cut short.
 *
 * A bundle holds the school's personal data and secrets: whoever writes one
 * keeps it readable by its owner only.
 */
import { createHash, type Hash } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { createGunzip, createGzip } from "node:zlib";

export const BUNDLE_FORMAT = "courselit-v0-bundle";
export const BUNDLE_VERSION = 1;

export type BundleHeader = {
  format: typeof BUNDLE_FORMAT;
  version: number;
  createdAt: string;
  /** The `courselit` CLI version that wrote it. */
  writtenBy: string;
  source: {
    /** The v0 `domains` document's `_id`. */
    domainId: string;
    /** The v0 school's subdomain (`domains.name`). */
    name: string;
  };
};

export type CollectionSummary = { count: number; sha256: string };

export type BundleTrailer = {
  end: true;
  collections: Record<string, CollectionSummary>;
};

export type Bundle = {
  header: BundleHeader;
  /** Raw v0 documents per collection, in the order they were written. */
  collections: Map<string, unknown[]>;
  summary: Record<string, CollectionSummary>;
};

export class BundleError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BundleError";
    this.code = code;
  }
}

type Tally = { count: number; hash: Hash };

function tally(tallies: Map<string, Tally>, collection: string, line: string): void {
  let entry = tallies.get(collection);
  if (!entry) {
    entry = { count: 0, hash: createHash("sha256") };
    tallies.set(collection, entry);
  }
  entry.count += 1;
  entry.hash.update(line);
  entry.hash.update("\n");
}

function summarize(tallies: Map<string, Tally>): Record<string, CollectionSummary> {
  return Object.fromEntries(
    [...tallies].map(([name, { count, hash }]) => [
      name,
      { count, sha256: hash.digest("hex") },
    ]),
  );
}

/**
 * Writes a bundle to `out`. Call `add` for each document, then `finish`,
 * which writes the trailer and waits until `out` has everything.
 */
export function createBundleWriter(
  out: Writable,
  header: Omit<BundleHeader, "format" | "version">,
) {
  const gzip = createGzip();
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", resolve);
    out.on("error", reject);
    gzip.on("error", reject);
  });
  gzip.pipe(out);
  const tallies = new Map<string, Tally>();
  const write = async (line: string) => {
    if (!gzip.write(`${line}\n`)) {
      await new Promise<void>((resolve) => gzip.once("drain", resolve));
    }
  };
  let started = false;
  const start = async () => {
    if (started) return;
    started = true;
    await write(
      JSON.stringify({ format: BUNDLE_FORMAT, version: BUNDLE_VERSION, ...header }),
    );
  };
  return {
    /** `document` is the document's relaxed Extended JSON text. */
    async add(collection: string, document: string): Promise<void> {
      await start();
      const line = `{"c":${JSON.stringify(collection)},"d":${document}}`;
      tally(tallies, collection, line);
      await write(line);
    },
    async finish(): Promise<Record<string, CollectionSummary>> {
      await start();
      const collections = summarize(tallies);
      gzip.end(
        `${JSON.stringify({ end: true, collections } satisfies BundleTrailer)}\n`,
      );
      await done;
      return collections;
    },
  };
}

function parse(line: string, lineNumber: number): Record<string, unknown> {
  try {
    const value = JSON.parse(line) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // reported below
  }
  throw new BundleError(
    "bundle_corrupt",
    `Line ${lineNumber} of the bundle isn't a JSON object.`,
  );
}

/**
 * Reads a whole bundle into memory and checks it: a known format, a trailer,
 * and counts and checksums that match. Throws a `BundleError` otherwise.
 */
export async function readBundle(input: Readable): Promise<Bundle> {
  const gunzip = createGunzip();
  const lines = createInterface({ input: input.pipe(gunzip), crlfDelay: Infinity });
  const failed = new Promise<never>((_, reject) => {
    gunzip.on("error", () =>
      reject(
        new BundleError(
          "bundle_corrupt",
          "The bundle isn't a gzip file, or it's damaged.",
        ),
      ),
    );
    input.on("error", reject);
  });
  // Only the race below observes it; a late error must not go unhandled.
  failed.catch(() => {});
  const read = async (): Promise<Bundle> => {
    let header: BundleHeader | null = null;
    let trailer: BundleTrailer | null = null;
    const collections = new Map<string, unknown[]>();
    const tallies = new Map<string, Tally>();
    let lineNumber = 0;
    for await (const line of lines) {
      lineNumber += 1;
      if (line === "") continue;
      if (trailer) {
        throw new BundleError("bundle_corrupt", "The bundle has data after its end.");
      }
      const value = parse(line, lineNumber);
      if (!header) {
        if (value.format !== BUNDLE_FORMAT) {
          throw new BundleError("bundle_unknown", "This isn't a CourseLit v0 bundle.");
        }
        if (value.version !== BUNDLE_VERSION) {
          throw new BundleError(
            "bundle_version_unsupported",
            `The bundle has format ${String(value.version)}; this version reads format ${BUNDLE_VERSION}.`,
          );
        }
        header = value as unknown as BundleHeader;
        continue;
      }
      if (value.end === true) {
        trailer = value as unknown as BundleTrailer;
        continue;
      }
      if (typeof value.c !== "string" || value.d === undefined) {
        throw new BundleError(
          "bundle_corrupt",
          `Line ${lineNumber} of the bundle isn't a document.`,
        );
      }
      tally(tallies, value.c, line);
      const list = collections.get(value.c);
      if (list) list.push(value.d);
      else collections.set(value.c, [value.d]);
    }
    if (!header) throw new BundleError("bundle_unknown", "The bundle is empty.");
    if (!trailer) {
      throw new BundleError(
        "bundle_truncated",
        "The bundle was cut short: it has no end.",
      );
    }
    const summary = summarize(tallies);
    const names = new Set([
      ...Object.keys(summary),
      ...Object.keys(trailer.collections ?? {}),
    ]);
    for (const name of names) {
      const expected = trailer.collections?.[name];
      const actual = summary[name];
      if (
        !expected ||
        !actual ||
        expected.count !== actual.count ||
        expected.sha256 !== actual.sha256
      ) {
        throw new BundleError(
          "bundle_checksum_mismatch",
          `The bundle's ${name} documents don't match its checksum.`,
        );
      }
    }
    return { header, collections, summary };
  };
  return Promise.race([read(), failed]);
}
