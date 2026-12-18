import { spawn } from "node:child_process";
import { tail } from "./compose.ts";
import { ConfigError, type MediaChoice } from "./config.ts";

type S3Media = Extract<MediaChoice, { kind: "s3" }>;

export interface S3CheckResult {
  /** The provider refuses object tags; MediaLit must not send them. */
  disableTagging: boolean;
  warnings: string[];
}

/** Runs `docker <args>` with extra environment variables. */
export type DockerRun = (
  args: string[],
  env: Record<string, string>,
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const dockerRun: DockerRun = (args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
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
  });

/** What MediaLit's `scripts/check-storage.ts --json` prints. */
interface MedialitResult {
  ok: boolean;
  tagging: "supported" | "unsupported" | "disabled";
  warnings: string[];
  problem?: { code: string; message: string };
}

/**
 * The settings MediaLit gets in docker-compose.yml (see render/compose.ts),
 * minus DISABLE_TAGGING: the check tries tags afresh every time.
 */
export function medialitStorageEnv(media: S3Media): Record<string, string> {
  return {
    CLOUD_ENDPOINT: media.endpoint,
    CLOUD_ENDPOINT_PUBLIC: media.endpoint,
    CLOUD_REGION: media.region,
    CLOUD_KEY: media.accessKey,
    CLOUD_SECRET: media.secretKey,
    CLOUD_BUCKET_NAME: media.privateBucket,
    CLOUD_PUBLIC_BUCKET_NAME: media.publicBucket,
    CDN_ENDPOINT: media.publicUrl,
  };
}

/**
 * Runs MediaLit's own storage check, in a one-off container of the MediaLit
 * image this CLI installs, so it tests the buckets exactly as MediaLit will
 * use them. It uploads a test file to each bucket and deletes it again.
 * Throws a ConfigError that says what to fix.
 */
export async function checkS3(
  media: S3Media,
  image: string,
  docker: DockerRun = dockerRun,
): Promise<S3CheckResult> {
  const env = medialitStorageEnv(media);
  // `-e NAME` passes the value from this process, so secrets stay out of
  // the command line.
  const args = [
    "run",
    "--rm",
    "--pull",
    "missing",
    ...Object.keys(env).flatMap((name) => ["-e", name]),
    image,
    "bun",
    "apps/api/scripts/check-storage.ts",
    "--json",
  ];
  let ran = await docker(args, env);
  let result = parse(ran.stdout);
  // Pulling the image fails now and then on a flaky registry or
  // credential helper; once more usually works.
  if (!result) {
    ran = await docker(args, env);
    result = parse(ran.stdout);
  }
  if (!result) {
    throw new ConfigError(
      `Couldn't run MediaLit's storage check (${image}):\n${tail(ran.stderr || ran.stdout, 8)}`,
    );
  }
  if (!result.ok) {
    throw new ConfigError(
      result.problem?.message ?? "MediaLit's storage check failed.",
    );
  }
  return {
    disableTagging: result.tagging === "unsupported",
    warnings: result.warnings,
  };
}

function parse(stdout: string): MedialitResult | undefined {
  try {
    const value = JSON.parse(stdout.trim()) as MedialitResult;
    return typeof value?.ok === "boolean" ? value : undefined;
  } catch {
    return undefined;
  }
}
