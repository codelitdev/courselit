import { describe, expect, test } from "bun:test";
import {
  checkDocker,
  checkPorts,
  checkSize,
  compareVersions,
  findPublicIp,
  type Run,
  readResources,
} from "../src/prechecks.ts";

const GB = 1024 ** 3;

const fake =
  (answers: Record<string, { ok: boolean; stdout?: string }>): Run =>
  async (cmd, args) => {
    const answer = answers[[cmd, ...args].join(" ")] ?? { ok: false };
    return { ok: answer.ok, stdout: answer.stdout ?? "" };
  };

describe("pre-checks", () => {
  test("Docker and Compose", async () => {
    const ok = fake({
      "docker version --format {{.Server.Version}}": { ok: true, stdout: "29.0.0" },
      "docker compose version --short": { ok: true, stdout: "v2.40.1\n" },
    });
    expect((await checkDocker(ok)).errors).toEqual([]);

    const old = fake({
      "docker version --format {{.Server.Version}}": { ok: true },
      "docker compose version --short": { ok: true, stdout: "2.17.3" },
    });
    expect((await checkDocker(old)).errors[0]).toContain("too old");

    const noDaemon = fake({ "docker --version": { ok: true } });
    expect((await checkDocker(noDaemon)).errors[0]).toContain("daemon");
    expect((await checkDocker(fake({}))).errors[0]).toContain("isn't installed");
  });

  test("compares versions", () => {
    expect(compareVersions("v2.20.0", [2, 20, 0])).toBe(0);
    expect(compareVersions("5.6.1", [2, 20, 0])).toBeGreaterThan(0);
    expect(compareVersions("2.3.3-desktop.1", [2, 20, 0])).toBeLessThan(0);
  });

  test("ports in use stop the install; ports it can't check don't", async () => {
    expect(
      (await checkPorts(async (p) => (p === 443 ? "busy" : "free"))).errors,
    ).toHaveLength(1);
    expect((await checkPorts(async () => "unknown")).errors).toEqual([]);
  });

  test("a small server only warns", () => {
    const small = { cpus: 2, memoryBytes: 4 * GB, freeDiskBytes: 30 * GB };
    expect(checkSize(small, true).warnings).toHaveLength(3);
    expect(checkSize(small, false)).toEqual({ errors: [], warnings: [] });
    expect(
      checkSize({ ...small, memoryBytes: 7.6 * GB, cpus: 4, freeDiskBytes: null }, true)
        .warnings,
    ).toEqual([]);
  });
});

describe("server size", () => {
  test("reads free disk space for a directory that doesn't exist yet", async () => {
    const resources = await readResources("/tmp/courselit-cli-not-here/a/b");
    expect(resources.freeDiskBytes).toBeGreaterThan(0);
  });
});

describe("public IP", () => {
  const reply = (body: string, status = 200) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;

  test("uses the address the lookup returns", async () => {
    expect(await findPublicIp(reply("203.0.113.5\n"))).toBe("203.0.113.5");
  });

  test("stays quiet when the lookup fails", async () => {
    expect(await findPublicIp(reply("nope"))).toBeUndefined();
    expect(await findPublicIp(reply("203.0.113.5", 500))).toBeUndefined();
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await findPublicIp(offline)).toBeUndefined();
  });
});
