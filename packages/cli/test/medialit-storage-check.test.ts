import { describe, expect, test } from "bun:test";
import type { MediaChoice } from "../src/config.ts";
import { ConfigError } from "../src/config.ts";
import {
  checkS3,
  type DockerRun,
  medialitStorageEnv,
} from "../src/medialit-storage-check.ts";
import { MEDIA } from "./fixtures.ts";

const media = MEDIA.s3 as Extract<MediaChoice, { kind: "s3" }>;
const IMAGE = "codelit/medialit:v9.9.9";

type Answer = { code: number; stdout: string; stderr?: string };

/** A docker that answers each run in turn and records what it was asked. */
function fakeDocker(...answers: Answer[]) {
  const calls: { args: string[]; env: Record<string, string> }[] = [];
  const docker: DockerRun = async (args, env) => {
    calls.push({ args, env });
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    return { stderr: "", ...answer };
  };
  return { docker, calls };
}

const json = (value: unknown, code = 0): Answer => ({
  code,
  stdout: JSON.stringify(value, null, 2),
});

describe("checkS3", () => {
  test("runs MediaLit's check in the pinned image, secrets by name only", async () => {
    const { docker, calls } = fakeDocker(
      json({ ok: true, tagging: "supported", warnings: [] }),
    );
    const result = await checkS3(media, IMAGE, docker);
    expect(result).toEqual({ disableTagging: false, warnings: [] });

    expect(calls).toHaveLength(1);
    const { args, env } = calls[0]!;
    expect(args.slice(0, 4)).toEqual(["run", "--rm", "--pull", "missing"]);
    expect(args.slice(-4)).toEqual([
      IMAGE,
      "bun",
      "apps/api/scripts/check-storage.ts",
      "--json",
    ]);
    // Values travel in the environment, never on the command line.
    expect(args.join(" ")).not.toContain(media.secretKey);
    expect(args.join(" ")).not.toContain(media.accessKey);
    expect(args).toContain("CLOUD_SECRET");
    expect(env).toEqual(medialitStorageEnv(media));
  });

  test("maps the settings the way docker-compose.yml gives them to MediaLit", () => {
    expect(medialitStorageEnv({ ...media, disableTagging: true })).toEqual({
      CLOUD_ENDPOINT: "https://account.r2.example.net",
      CLOUD_ENDPOINT_PUBLIC: "https://account.r2.example.net",
      CLOUD_REGION: "auto",
      CLOUD_KEY: "access-key",
      CLOUD_SECRET: "secret/key+1",
      CLOUD_BUCKET_NAME: "school-private",
      CLOUD_PUBLIC_BUCKET_NAME: "school-public",
      CDN_ENDPOINT: "https://cdn.example.net",
    });
  });

  test("turns off tagging when the provider refuses tags, and passes warnings on", async () => {
    const { docker } = fakeDocker(
      json({
        ok: true,
        tagging: "unsupported",
        warnings: ["Anyone can download files from the private bucket"],
      }),
    );
    expect(await checkS3(media, IMAGE, docker)).toEqual({
      disableTagging: true,
      warnings: ["Anyone can download files from the private bucket"],
    });
  });

  test("throws MediaLit's message when storage doesn't work", async () => {
    const message =
      'Couldn\'t upload to the private bucket "school-private" (404 NoSuchBucket). Create the bucket, or fix its name.';
    const { docker, calls } = fakeDocker(
      json(
        {
          ok: false,
          tagging: "supported",
          warnings: [],
          problem: { code: "no_such_bucket", message },
        },
        1,
      ),
    );
    const error = await checkS3(media, IMAGE, docker).catch((e) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toBe(message);
    // A clear answer isn't retried.
    expect(calls).toHaveLength(1);
  });

  test("tries once more when the check doesn't run, then says why", async () => {
    const pullFailed: Answer = {
      code: 125,
      stdout: "",
      stderr: "Unable to find image locally\nerror getting credentials",
    };
    const flaky = fakeDocker(
      pullFailed,
      json({ ok: true, tagging: "supported", warnings: [] }),
    );
    expect(await checkS3(media, IMAGE, flaky.docker)).toEqual({
      disableTagging: false,
      warnings: [],
    });
    expect(flaky.calls).toHaveLength(2);

    const broken = fakeDocker(pullFailed);
    const error = await checkS3(media, IMAGE, broken.docker).catch((e) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toContain(`Couldn't run MediaLit's storage check (${IMAGE})`);
    expect(error.message).toContain("error getting credentials");
    expect(broken.calls).toHaveLength(2);
  });
});
