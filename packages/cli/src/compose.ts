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
    new Promise((resolve, reject) => {
      const child = spawn("docker", ["compose", ...args], {
        cwd: dir,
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
