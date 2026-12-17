// Kept for deployments that run it directly (the infra migration Jobs).
// New callers use `courselit-internal migrate`.
import { runMigrations } from "../src/db/run-migrations.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL_REQUIRED");
const { tables } = await runMigrations(databaseUrl);
process.stdout.write(`${JSON.stringify({ migrated: true, tables })}\n`);
