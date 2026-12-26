import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrationsFolder } from "./db/migrate.js";

/**
 * PGlite databases for tests. Loading one takes most of a second and the tests
 * use one per test, so a closed test's database is emptied (tens of
 * milliseconds) and handed to the next test instead.
 */

/** Databases kept for the next test; tests rarely open more than two at once. */
const MAX_IDLE = 2;
/** System tables still grow a little with each use, so databases are replaced. */
const MAX_USES = 100;

type PooledDatabase = { client: PGlite; schema: string; reset: string; uses: number };

let migratedDataDir: Promise<Blob> | null = null;
const idle: PooledDatabase[] = [];

async function publicTables(client: PGlite): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    "select format('%I', tablename) as name from pg_tables where schemaname = 'public'",
  );
  if (rows.length === 0) throw new Error("migrations_did_not_create_tables");
  return rows.map(({ name }) => name);
}

/** Emptying a database would also delete rows a migration added. */
async function assertNoSeededRows(client: PGlite): Promise<void> {
  const tables = await publicTables(client);
  const { rows } = await client.query<{ name: string }>(
    tables
      .map((name) => `select '${name}' as name where exists (select from ${name})`)
      .join(" union all "),
  );
  if (rows.length > 0) {
    throw new Error(
      `migrations_added_rows:${rows.map(({ name }) => name).join(",")}: restore them in the reset of pglite-pool.ts`,
    );
  }
}

/** A data directory with every migration applied, built once per process. */
function migratedPgliteDataDir(): Promise<Blob> {
  migratedDataDir ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const template = new PGlite();
    try {
      await migrate(drizzle(template), { migrationsFolder });
      await assertNoSeededRows(template);
      // Without it, every copy would replay the migrations from the WAL.
      await template.exec("CHECKPOINT");
      return await template.dumpDataDir("none");
    } finally {
      await template.close();
    }
  })().catch((error: unknown) => {
    migratedDataDir = null;
    throw error;
  });
  return migratedDataDir;
}

/** Changes whenever a test adds, drops or replaces a table, column, constraint, index, trigger or function. */
async function schemaFingerprint(client: PGlite): Promise<string> {
  const { rows } = await client.query<{ fingerprint: string }>(`
    select concat_ws(':',
      (select count(*) || '/' || max(oid::bigint) from pg_class where relkind <> 't'),
      (select count(*) from pg_attribute where not attisdropped),
      (select count(*) || '/' || max(oid::bigint) from pg_constraint),
      (select count(*) || '/' || max(oid::bigint) from pg_trigger),
      (select count(*) || '/' || max(oid::bigint) from pg_proc)
    ) as fingerprint`);
  return rows[0]!.fingerprint;
}

async function loadDatabase(): Promise<PooledDatabase> {
  const { PGlite } = await import("@electric-sql/pglite");
  const client = new PGlite({ loadDataDir: await migratedPgliteDataDir() });
  const tables = await publicTables(client);
  // Replica mode skips foreign keys and triggers, so table order doesn't matter.
  const reset = [
    "set session_replication_role = replica",
    ...tables.map((name) => `delete from ${name}`),
    "set session_replication_role = default",
  ].join(";\n");
  return { client, schema: await schemaFingerprint(client), reset, uses: 0 };
}

/**
 * Leaves every table as a new database has it, storage included. Deleting alone
 * frees slots that later rows fill out of order, which breaks tests that read
 * rows in the order they were added; VACUUM gives the emptied pages back.
 */
async function empty({ client, reset }: PooledDatabase): Promise<void> {
  await client.exec(reset);
  const { rows } = await client.query<{ name: string }>(`
    select format('%I', relname) as name from pg_class
    where relnamespace = 'public'::regnamespace and relkind = 'r' and pg_relation_size(oid) > 0`);
  if (rows.length === 0) return;
  const used = rows.map(({ name }) => name).join(", ");
  await client.exec(`vacuum (truncate) ${used}`);
  // VACUUM records that the tables are empty; a new database doesn't know yet,
  // and the planner treats the two differently.
  await client.exec(
    "update pg_class set relpages = 0, reltuples = -1, relallvisible = 0 where relnamespace = 'public'::regnamespace and reltuples <> -1",
  );
}

async function release(database: PooledDatabase): Promise<void> {
  try {
    if (idle.length < MAX_IDLE && database.uses < MAX_USES) {
      // Drops session settings, temporary tables and locks the test left.
      await database.client.exec("discard all");
      if ((await schemaFingerprint(database.client)) === database.schema) {
        await empty(database);
        idle.push(database);
        return;
      }
    }
  } catch {
    // Left in a state it can't be reset from; the next test loads a new one.
  }
  await database.client.close();
}

/**
 * An empty migrated database. Once closed, its client refuses further calls, so
 * work a test left running can't write into the next test's data.
 */
export async function acquirePglite(): Promise<PGlite> {
  const database = idle.pop() ?? (await loadDatabase());
  database.uses++;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await release(database);
  };
  return new Proxy(database.client, {
    get(client, property) {
      if (property === "close") return close;
      if (property === "closed") return closed;
      const value = Reflect.get(client, property, client);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (closed) throw new Error("PGlite is closed");
        return value.apply(client, args);
      };
    },
  });
}
