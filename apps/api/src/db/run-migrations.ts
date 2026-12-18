import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { migrationsFolder } from "./migrate.js";

/** Any constant works; it only has to be the same for every migration run. */
const MIGRATION_LOCK_KEY = 7_204_311_905;

export type MigrationResult = {
  /** Migrations applied by this run; 0 when the schema was already current. */
  applied: number;
  /** Migrations recorded in total after this run. */
  total: number;
  tables: string[];
};

/**
 * Applies the schema migrations shipped in this build. Runs under a Postgres
 * advisory lock, so two runs at once (a deploy Job and `courselit install`,
 * say) apply them one after the other instead of racing.
 */
export async function runMigrations(databaseUrl: string): Promise<MigrationResult> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    const before = await recordedMigrations(client);
    await migrate(drizzle(client), { migrationsFolder });
    const after = await recordedMigrations(client);
    const tables = await client.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' order by tablename",
    );
    return {
      applied: after - before,
      total: after,
      tables: tables.rows.map((row) => row.tablename),
    };
  } finally {
    await client
      .query("select pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    await client.end();
  }
}

async function recordedMigrations(client: Client): Promise<number> {
  const exists = await client.query<{ table: string | null }>(
    "select to_regclass('drizzle.__drizzle_migrations')::text as table",
  );
  if (!exists.rows[0]?.table) return 0;
  const count = await client.query<{ count: string }>(
    "select count(*)::text as count from drizzle.__drizzle_migrations",
  );
  return Number(count.rows[0]?.count ?? 0);
}
