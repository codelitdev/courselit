import { spawn } from "node:child_process";

export interface ComposeResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `docker compose <args>` for one installation. */
export type Compose = (
  args: string[],
  opts?: { input?: string },
) => Promise<ComposeResult>;

export function composeIn(dir: string): Compose {
  return (args, opts = {}) =>
    runDocker(["compose", ...args], { cwd: dir, input: opts.input });
}

/** Runs `docker <args>` and collects its output. */
export function runDocker(
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; input?: string } = {},
): Promise<ComposeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : undefined,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(opts.input ?? "");
  });
}

/** The last lines of some output, for error messages. */
export function tail(text: string, lines = 15): string {
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}
