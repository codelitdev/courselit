import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { backup, type Dump, needsBackup } from "../src/backup.ts";
import type { Compose } from "../src/compose.ts";
import { checkConfig } from "../src/config.ts";
import { IMAGES } from "../src/pins.ts";
import { buildMetadata } from "../src/render/metadata.ts";
import { configWith, MEDIA } from "./fixtures.ts";

const old = {
  ...buildMetadata(checkConfig(configWith(MEDIA.rustfs)), IMAGES),
  cli: "0.80.0-alpha.0",
  images: { ...IMAGES, courselitApi: "codelit/courselit-api:0.79.0" },
};
const NOW = new Date("2026-12-18T10:20:30.400Z");

describe("needsBackup", () => {
  test("only when an earlier installation had other images", () => {
    expect(needsBackup(null, IMAGES)).toBe(false);
    expect(needsBackup({ ...old, images: IMAGES }, IMAGES)).toBe(false);
    expect(needsBackup(old, IMAGES)).toBe(true);
  });
});

function fakeCompose(postgres = "abc123\n", upCode = 0) {
  const calls: string[] = [];
  const compose: Compose = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "ps") return { code: 0, stdout: postgres, stderr: "" };
    return { code: upCode, stdout: "", stderr: "postgres failed" };
  };
  return { compose, calls };
}

const dumpOf =
  (sql: string, code = 0, stderr = ""): ((dir: string) => Dump) =>
  () => ({
    stdout: Readable.from([sql]),
    done: Promise.resolve({ code, stderr }),
  });

async function installation() {
  const dir = await mkdtemp(path.join(tmpdir(), "courselit-backup-"));
  await writeFile(path.join(dir, ".env"), "POSTGRES_PASSWORD=pw\n", { mode: 0o600 });
  return dir;
}

describe("backup", () => {
  test("dumps every database gzipped, and keeps .env beside it", async () => {
    const dir = await installation();
    const { compose, calls } = fakeCompose();
    const saved = await backup(dir, old, {
      compose,
      dump: dumpOf("CREATE DATABASE courselit;\n"),
      now: NOW,
    });
    const base = path.join(dir, "backups", "2026-12-18T10-20-30-400Z-0.80.0-alpha.0");
    expect(saved).toEqual({ dump: `${base}.sql.gz`, env: `${base}.env` });
    expect(gunzipSync(await readFile(`${base}.sql.gz`)).toString()).toBe(
      "CREATE DATABASE courselit;\n",
    );
    expect(await readFile(`${base}.env`, "utf8")).toBe("POSTGRES_PASSWORD=pw\n");
    expect((await stat(`${base}.sql.gz`)).mode & 0o777).toBe(0o600);
    expect((await stat(`${base}.env`)).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(dir, "backups"))).mode & 0o777).toBe(0o700);
    expect(calls).toEqual(["ps --all --quiet postgres", "up -d --wait postgres"]);
  });

  test("skips an installation that never started", async () => {
    const dir = await installation();
    const { compose, calls } = fakeCompose("");
    const projects: string[] = [];
    const volume = async (project: string) => {
      projects.push(project);
      return { code: 0, stdout: "" };
    };
    expect(await backup(dir, old, { compose, volume, dump: dumpOf("") })).toBeNull();
    expect(calls).toEqual(["ps --all --quiet postgres"]);
    expect(projects).toEqual([`courselit-${old.name}`]);
  });

  test("backs up a stopped installation whose database volume remains", async () => {
    const dir = await installation();
    const { compose, calls } = fakeCompose("");
    const saved = await backup(dir, old, {
      compose,
      volume: async () => ({ code: 0, stdout: "courselit-test_postgres-data\n" }),
      dump: dumpOf("SELECT 1;\n"),
      now: NOW,
    });
    expect(saved?.dump).toEndWith(".sql.gz");
    expect(calls).toEqual(["ps --all --quiet postgres", "up -d --wait postgres"]);
  });

  test("fails rather than skips when Docker can't say whether a database exists", async () => {
    const dir = await installation();
    const failing: Compose = async () => ({
      code: 1,
      stdout: "",
      stderr: "daemon down",
    });
    await expect(
      backup(dir, old, { compose: failing, dump: dumpOf("") }),
    ).rejects.toThrow("Docker couldn't list the services:\ndaemon down");
    await expect(
      backup(dir, old, {
        compose: fakeCompose("").compose,
        volume: async () => ({ code: 1, stdout: "" }),
        dump: dumpOf(""),
      }),
    ).rejects.toThrow("Docker couldn't list the volumes.");
  });

  test("stops the update when the dump fails, leaving no partial file", async () => {
    const dir = await installation();
    await expect(
      backup(dir, old, {
        compose: fakeCompose().compose,
        dump: dumpOf("partial", 1, "pg_dumpall: error: connection failed"),
        now: NOW,
      }),
    ).rejects.toThrow(
      /pg_dumpall failed:\npg_dumpall: error: connection failed[\s\S]*--no-backup/,
    );
    expect(await readdir(path.join(dir, "backups"))).toEqual([]);
  });

  test("stops when PostgreSQL doesn't start", async () => {
    const dir = await installation();
    await expect(
      backup(dir, old, { compose: fakeCompose("abc\n", 1).compose, dump: dumpOf("") }),
    ).rejects.toThrow("PostgreSQL didn't start:\npostgres failed");
  });
});
