import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { SETUP_SCRIPT } from "./pins.ts";

export type Run = (
  cmd: string,
  args: string[],
) => Promise<{ ok: boolean; stdout: string }>;

export const run: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30_000 }, (error, stdout) => {
      resolve({ ok: !error, stdout: String(stdout ?? "") });
    });
  });

export interface CheckResult {
  /** Stops the install. */
  errors: string[];
  /** Printed; the install goes on. */
  warnings: string[];
}

/** Compose 2.20 added `--wait` with one-off services that exit. */
const MIN_COMPOSE = [2, 20, 0];

export function compareVersions(a: string, b: number[]): number {
  const parts = a.replace(/^v/, "").split(/[.+-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (parts[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function checkDocker(exec: Run = run): Promise<CheckResult> {
  const errors: string[] = [];
  const client = await exec("docker", ["version", "--format", "{{.Server.Version}}"]);
  if (!client.ok) {
    const installed = await exec("docker", ["--version"]);
    errors.push(
      installed.ok
        ? "Docker is installed, but its daemon isn't running or this user can't reach it. Start Docker, or add this user to the docker group."
        : `Docker isn't installed. This sets it up and runs the installer again:\n  ${SETUP_SCRIPT}\nOr install Docker Engine yourself: https://docs.docker.com/engine/install/`,
    );
    return { errors, warnings: [] };
  }
  const compose = await exec("docker", ["compose", "version", "--short"]);
  if (!compose.ok) {
    errors.push(
      `Docker Compose v2 isn't installed. This sets it up and runs the installer again:\n  ${SETUP_SCRIPT}\nOr install the docker-compose-plugin package: https://docs.docker.com/compose/install/linux/`,
    );
  } else if (compareVersions(compose.stdout.trim(), MIN_COMPOSE) < 0) {
    errors.push(
      `Docker Compose ${compose.stdout.trim()} is too old. Update it to ${MIN_COMPOSE.join(".")} or later, or run this, which does it and runs the installer again:\n  ${SETUP_SCRIPT}`,
    );
  }
  return { errors, warnings: [] };
}

/** "busy" when something listens there; "unknown" when this user can't tell. */
export function probePort(port: number): Promise<"free" | "busy" | "unknown"> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      resolve(error.code === "EADDRINUSE" ? "busy" : "unknown");
    });
    server.listen({ port, host: "0.0.0.0", exclusive: true }, () => {
      server.close(() => resolve("free"));
    });
  });
}

export async function checkPorts(
  probe: (port: number) => Promise<"free" | "busy" | "unknown"> = probePort,
): Promise<CheckResult> {
  const errors: string[] = [];
  for (const port of [80, 443]) {
    if ((await probe(port)) === "busy") {
      errors.push(
        `Port ${port} is in use. CourseLit's proxy needs ports 80 and 443: stop the web server that uses it, or install on another server.`,
      );
    }
  }
  return { errors, warnings: [] };
}

export interface Resources {
  cpus: number;
  memoryBytes: number;
  freeDiskBytes: number | null;
}

/** `dir` need not exist yet: the free space is read from its nearest existing parent. */
export async function readResources(dir: string): Promise<Resources> {
  let freeDiskBytes: number | null = null;
  for (let current = path.resolve(dir); ; ) {
    try {
      const fs = await statfs(current);
      freeDiskBytes = fs.bavail * fs.bsize;
      break;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return { cpus: os.availableParallelism(), memoryBytes: os.totalmem(), freeDiskBytes };
}

const GB = 1024 ** 3;

/** docs/cli.md, section 3.7. Below these the install goes on, with a warning. */
export function checkSize(resources: Resources, bundledMedia: boolean): CheckResult {
  const want = bundledMedia
    ? { cpus: 4, memoryGb: 8, diskGb: 40 }
    : { cpus: 2, memoryGb: 4, diskGb: 20 };
  const warnings: string[] = [];
  if (resources.cpus < want.cpus) {
    warnings.push(
      `This server has ${resources.cpus} CPUs; ${want.cpus} are recommended.`,
    );
  }
  // Servers sold as 8 GB report a little less.
  if (resources.memoryBytes < want.memoryGb * GB * 0.9) {
    warnings.push(
      `This server has ${(resources.memoryBytes / GB).toFixed(1)} GB of memory; ${want.memoryGb} GB is recommended.`,
    );
  }
  if (resources.freeDiskBytes !== null && resources.freeDiskBytes < want.diskGb * GB) {
    warnings.push(
      `${(resources.freeDiskBytes / GB).toFixed(1)} GB of disk is free; at least ${want.diskGb} GB is recommended${bundledMedia ? ", plus room for your files and for video processing" : ""}.`,
    );
  }
  return { errors: [], warnings };
}

/**
 * This server's public IPv4 address as the internet sees it, or undefined when
 * it can't be found quickly. Only offered as a default, so failures are quiet.
 */
export async function findPublicIp(
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const response = await fetchImpl("https://api.ipify.org", {
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return undefined;
    const ip = (await response.text()).trim();
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) ? ip : undefined;
  } catch {
    return undefined;
  }
}
