/**
 * Exports one school from a CourseLit v0 MongoDB into a migration bundle
 * (docs/cli.md, sections 4.1 and 4.2). MongoDB is only ever read.
 *
 * Every collection whose documents carry the school's `domain` goes into the
 * bundle, including ones no importer reads yet: what can't be imported is
 * kept and reported instead of dropped. Sign-in state, rate limits and logs
 * stay behind ({@link NOT_EXPORTED}).
 */
import { createWriteStream } from "node:fs";
import { access, rename, rm } from "node:fs/promises";
import {
  type CollectionSummary,
  createBundleWriter,
} from "@courselit/migration-bundle";
import {
  BSON,
  type Db,
  type Document,
  type Filter,
  MongoClient,
  ObjectId,
} from "mongodb";
import { CLI_VERSION } from "../pins.ts";

/** Collections that are never exported: sign-in state, tokens and logs. */
export const NOT_EXPORTED: ReadonlySet<string> = new Set([
  "sessions",
  // Sign-in with Google and the like, with the provider's access tokens.
  "accounts",
  "verifications",
  "verificationtokens",
  "verification_tokens",
  "verificationRequests",
  "ratelimitevents",
  "emailreplytokens",
  "apikeys",
  "mailrequeststatuses",
  "logs",
  "queue_logs",
  "queue-logs",
]);

export type V0School = {
  id: string;
  /** The subdomain, v0's `domains.name`. */
  name: string;
  customDomain: string | null;
  deleted: boolean;
};

/** What the export reads. `mongoSource` gives it a real database. */
export type V0Source = {
  schools(): Promise<V0School[]>;
  collections(): Promise<string[]>;
  /** The school's `domains` document, as relaxed Extended JSON. */
  domain(schoolId: string): Promise<string | null>;
  /** The collection's documents of that school, as relaxed Extended JSON. */
  documents(collection: string, schoolId: string): AsyncIterable<string>;
};

export class ExportError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ExportError";
    this.code = code;
  }
}

const ejson = (document: Document) => BSON.EJSON.stringify(document, { relaxed: true });

export function mongoSource(db: Db): V0Source {
  return {
    async schools() {
      const domains = await db
        .collection("domains")
        .find({}, { projection: { name: 1, customDomain: 1, deleted: 1 } })
        .toArray();
      return domains.map((domain) => ({
        id: String(domain._id),
        name: typeof domain.name === "string" ? domain.name : "",
        customDomain:
          typeof domain.customDomain === "string" && domain.customDomain
            ? domain.customDomain
            : null,
        deleted: domain.deleted === true,
      }));
    },
    async collections() {
      const list = await db
        .listCollections({ type: "collection" }, { nameOnly: true })
        .toArray();
      return list
        .map((item) => item.name)
        .filter((name) => !name.startsWith("system."));
    },
    async domain(schoolId) {
      const document = await db
        .collection("domains")
        .findOne({ _id: domainKey(schoolId) } as Filter<Document>);
      return document ? ejson(document) : null;
    },
    async *documents(collection, schoolId) {
      const cursor = db.collection(collection).find({ domain: domainKey(schoolId) });
      try {
        for await (const document of cursor) yield ejson(document);
      } finally {
        await cursor.close();
      }
    },
  };
}

/** v0 keys documents to their school by the domain's ObjectId. */
function domainKey(id: string): ObjectId | string {
  return ObjectId.isValid(id) && id.length === 24 ? new ObjectId(id) : id;
}

/**
 * Picks the school to move: the one `wanted` names (its subdomain or custom
 * domain), or the only one when there is just one.
 */
export function pickSchool(schools: readonly V0School[], wanted?: string): V0School {
  const live = schools.filter((school) => !school.deleted);
  if (wanted) {
    const name = wanted.trim().toLowerCase();
    const match = live.find(
      (school) =>
        school.name.toLowerCase() === name ||
        school.customDomain?.toLowerCase() === name,
    );
    if (!match) {
      throw new ExportError(
        "school_not_found",
        `There's no school named ${wanted} in this database. Give its subdomain or custom domain.`,
      );
    }
    return match;
  }
  if (live.length === 1) return live[0]!;
  if (live.length === 0) {
    throw new ExportError(
      "no_school",
      "This database has no CourseLit school. Check the database name in the connection string.",
    );
  }
  const shown = live.slice(0, 10).map((school) => school.name);
  const more =
    live.length > shown.length ? `, and ${live.length - shown.length} more` : "";
  throw new ExportError(
    "school_required",
    `This database has ${live.length} schools: ${shown.join(", ")}${more}. Pick one with --school.`,
  );
}

export type ExportResult = {
  school: V0School;
  collections: Record<string, CollectionSummary>;
};

/**
 * Writes the school's bundle to `path`, readable by the current user only.
 * The file appears only once it's complete, and an existing file is never
 * overwritten.
 */
export async function exportSchool(
  source: V0Source,
  path: string,
  options: { school?: string; now?: () => Date } = {},
): Promise<ExportResult> {
  await ensureFree(path);
  const school = pickSchool(await source.schools(), options.school);
  const domain = await source.domain(school.id);
  if (!domain)
    throw new ExportError("no_school", "The school disappeared during the export.");
  const collections = (await source.collections())
    .filter((name) => name !== "domains" && !NOT_EXPORTED.has(name))
    .sort();

  const partial = `${path}.partial`;
  const out = createWriteStream(partial, { mode: 0o600, flags: "wx" });
  try {
    await new Promise<void>((resolve, reject) => {
      out.once("open", () => resolve());
      out.once("error", reject);
    });
  } catch (error) {
    throw new ExportError(
      "bundle_not_writable",
      `Couldn't create ${partial}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    const writer = createBundleWriter(out, {
      createdAt: (options.now?.() ?? new Date()).toISOString(),
      writtenBy: CLI_VERSION,
      source: { domainId: school.id, name: school.name },
    });
    await writer.add("domains", domain);
    for (const collection of collections) {
      for await (const document of source.documents(collection, school.id)) {
        await writer.add(collection, document);
      }
    }
    const summary = await writer.finish();
    await ensureFree(path);
    await rename(partial, path);
    return { school, collections: summary };
  } catch (error) {
    out.destroy();
    await rm(partial, { force: true });
    throw error;
  }
}

async function ensureFree(path: string): Promise<void> {
  try {
    await access(path);
  } catch {
    return;
  }
  throw new ExportError(
    "bundle_exists",
    `${path} already exists. Move it away or pick another name.`,
  );
}

/** Connects to v0's MongoDB. The export only ever reads from it. */
export async function withMongo<T>(
  uri: string,
  use: (db: Db) => Promise<T>,
): Promise<T> {
  const client = new MongoClient(uri, {
    readPreference: "secondaryPreferred",
    appName: "courselit-migrate",
  });
  try {
    await client.connect();
  } catch (error) {
    throw new ExportError(
      "mongo_unreachable",
      `Couldn't connect to MongoDB: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return await use(client.db());
  } finally {
    await client.close();
  }
}
