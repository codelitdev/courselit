import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { type Compose, composeIn, tail } from "./compose.ts";
import { ConfigError } from "./config.ts";
import type { ImageSet } from "./pins.ts";
import type { InstallMetadata } from "./render/metadata.ts";

/** Whether a re-run changes the images, so the databases are backed up first. */
export function needsBackup(
  previous: InstallMetadata | null,
  images: ImageSet,
): previous is InstallMetadata {
  if (!previous) return false;
  return Object.entries(images).some(
    ([key, image]) => previous.images?.[key as keyof ImageSet] !== image,
  );
}

/** A running `pg_dumpall`: its output, and its exit once the output is read. */
export interface Dump {
  stdout: Readable;
  done: Promise<{ code: number; stderr: string }>;
}

function dumpIn(dir: string): Dump {
  const child = spawn(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "postgres",
      "pg_dumpall",
      "-U",
      "postgres",
      "--clean",
      "--if-exists",
    ],
    { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const done = new Promise<{ code: number; stderr: string }>((resolve) => {
    child.on("error", (error) => resolve({ code: 1, stderr: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
  return { stdout: child.stdout, done };
}

/**
 * Lists the installation's PostgreSQL data volume, which outlives its
 * container (`docker compose down` removes only the container).
 */
function databaseVolume(project: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      "docker",
      [
        "volume",
        "ls",
        "--quiet",
        "--filter",
        `label=com.docker.compose.project=${project}`,
        "--filter",
        "label=com.docker.compose.volume=postgres-data",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.on("error", () => resolve({ code: 1, stdout }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
}

export interface BackupDeps {
  compose?: Compose;
  volume?: (project: string) => Promise<{ code: number; stdout: string }>;
  dump?: (dir: string) => Dump;
  now?: Date;
}

export interface Backup {
  /** The gzipped SQL of every database: CourseLit's, SendLit's and MediaLit's. */
  dump: string;
  /** The `.env` the databases belong to, with its passwords. */
  env: string;
}

/**
 * Backs up an installation before its images change: every PostgreSQL
 * database, dumped with `pg_dumpall` into `backups/` and gzipped, plus the
 * `.env` it was made with. Runs against the old `docker-compose.yml`, so call
 * it before writing the new files. Returns null when no database exists yet:
 * neither PostgreSQL's container nor its data volume.
 */
export async function backup(
  dir: string,
  previous: InstallMetadata,
  deps: BackupDeps = {},
): Promise<Backup | null> {
  const compose = deps.compose ?? composeIn(dir);
  const dump = deps.dump ?? dumpIn;
  // The database is absent only when neither its container nor its volume
  // exists; when Docker can't tell, back up anyway or fail.
  const container = await compose(["ps", "--all", "--quiet", "postgres"]);
  if (container.code !== 0) {
    throw backupError(`Docker couldn't list the services:\n${tail(container.stderr)}`);
  }
  if (!container.stdout.trim()) {
    const volume = await (deps.volume ?? databaseVolume)(`courselit-${previous.name}`);
    if (volume.code !== 0) throw backupError("Docker couldn't list the volumes.");
    if (!volume.stdout.trim()) return null;
  }

  const started = await compose(["up", "-d", "--wait", "postgres"]);
  if (started.code !== 0) {
    throw backupError(`PostgreSQL didn't start:\n${tail(started.stderr)}`);
  }

  const folder = path.join(dir, "backups");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  const stamp = (deps.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const base = path.join(folder, `${stamp}-${previous.cli}`);
  const target = `${base}.sql.gz`;
  const temp = `${target}.tmp-${process.pid}`;

  const running = dump(dir);
  try {
    await pipeline(
      running.stdout,
      createGzip(),
      createWriteStream(temp, { mode: 0o600 }),
    );
    const { code, stderr } = await running.done;
    if (code !== 0) throw backupError(`pg_dumpall failed:\n${tail(stderr)}`);
  } catch (error) {
    await rm(temp, { force: true });
    if (error instanceof ConfigError) throw error;
    throw backupError(`Couldn't write ${target}: ${(error as Error).message}`);
  }
  await rename(temp, target);

  const env = `${base}.env`;
  await copyFile(path.join(dir, ".env"), env);
  await chmod(env, 0o600);
  return { dump: target, env };
}

function backupError(why: string) {
  return new ConfigError(
    `Couldn't back up the databases before updating, so nothing was changed. ${why}\n` +
      "Fix it and run the installer again, or update without a backup with --no-backup.",
  );
}
