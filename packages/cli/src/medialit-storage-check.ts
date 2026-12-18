import { runDocker, tail } from "./compose.ts";
import { ConfigError, type MediaChoice } from "./config.ts";

type S3Media = Extract<MediaChoice, { kind: "s3" }>;

/**
 * Runs MediaLit's own storage check (`scripts/check-storage.ts`) in a
 * one-off container of the MediaLit image this CLI installs, with the
 * settings docker-compose.yml gives MediaLit. It uploads a test file to
 * each bucket and deletes it again. Throws a ConfigError that says what to fix.
 */
export async function checkS3(
  media: S3Media,
  image: string,
  docker = runDocker,
): Promise<{ disableTagging: boolean; warnings: string[] }> {
  // No DISABLE_TAGGING: the check tries tags afresh every time.
  const env = {
    CLOUD_ENDPOINT: media.endpoint,
    CLOUD_ENDPOINT_PUBLIC: media.endpoint,
    CLOUD_REGION: media.region,
    CLOUD_KEY: media.accessKey,
    CLOUD_SECRET: media.secretKey,
    CLOUD_BUCKET_NAME: media.privateBucket,
    CLOUD_PUBLIC_BUCKET_NAME: media.publicBucket,
    CDN_ENDPOINT: media.publicUrl,
  };
  // `-e NAME` takes the value from this process's environment, so secrets
  // stay out of the command line.
  const ran = await docker(
    [
      "run",
      "--rm",
      ...Object.keys(env).flatMap((name) => ["-e", name]),
      image,
      "bun",
      "apps/api/scripts/check-storage.ts",
      "--json",
    ],
    { env },
  );
  let result: {
    ok?: unknown;
    tagging?: string;
    warnings?: string[];
    problem?: { message: string };
  };
  try {
    result = JSON.parse(ran.stdout) ?? {};
  } catch {
    result = {};
  }
  if (typeof result.ok !== "boolean") {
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
    warnings: result.warnings ?? [],
  };
}
