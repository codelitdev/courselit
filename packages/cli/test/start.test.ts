import { describe, expect, test } from "bun:test";
import type { Compose } from "../src/compose.ts";
import { checkConfig } from "../src/config.ts";
import { start } from "../src/start.ts";
import { PlainUi } from "../src/ui.ts";
import { configWith, MEDIA } from "./fixtures.ts";

const config = checkConfig(configWith(MEDIA.rustfs));
const BOOTSTRAP_LOG =
  '{"level":30,"organizationId":"org_1","msg":"Initial organization bootstrap completed"}';

function fakeCompose(answers: Record<string, { code?: number; stdout?: string }>) {
  const calls: string[] = [];
  const compose: Compose = async (args) => {
    const key = args.join(" ");
    calls.push(key);
    const match = Object.entries(answers).find(([prefix]) => key.startsWith(prefix));
    return { code: match?.[1].code ?? 0, stdout: match?.[1].stdout ?? "", stderr: "" };
  };
  return { compose, calls };
}

const okSendlit = async (method: string, path: string) =>
  method === "GET"
    ? { status: 200, body: { items: [] } }
    : path.endsWith("/esps")
      ? { status: 201, body: { espId: "esp_1", status: "draft" } }
      : { status: 200, body: { success: true } };

describe("starting", () => {
  test("pulls, starts, sets up email and checks the address", async () => {
    const lines: string[] = [];
    const { compose, calls } = fakeCompose({
      "logs --no-log-prefix sendlit-init": { stdout: BOOTSTRAP_LOG },
    });
    const result = await start(compose, config, new PlainUi((l) => lines.push(l)), {
      deliverySetupKey: "key",
      sendlit: okSendlit,
      probe: async () => true,
    });
    expect(result).toEqual({ emailWorks: true, reachable: true });
    expect(calls).toEqual([
      "pull --quiet",
      "up -d --wait --wait-timeout 600",
      "logs --no-log-prefix sendlit-init",
    ]);
    expect(lines).toContain(
      `✓ Email set up. SendLit sent a test email to ${config.adminEmail}`,
    );
  });

  test("names the services that didn't start, with their logs", async () => {
    const { compose } = fakeCompose({
      "up ": { code: 1 },
      "ps --all": {
        stdout: [
          '{"Service":"api","State":"running","Health":"unhealthy"}',
          '{"Service":"postgres","State":"running","Health":"healthy"}',
          '{"Service":"courselit-migrate","State":"exited","ExitCode":1}',
        ].join("\n"),
      },
      "logs --no-log-prefix --tail 15 courselit-migrate": { stdout: "relation exists" },
    });
    await expect(
      start(compose, config, new PlainUi(() => {}), {
        deliverySetupKey: "key",
        sendlit: okSendlit,
        probe: async () => true,
      }),
    ).rejects.toThrow(
      /These services didn't start: api, courselit-migrate\.[\s\S]*relation exists/,
    );
  });

  test("an address that doesn't answer is a warning, not a failure", async () => {
    const lines: string[] = [];
    const { compose } = fakeCompose({
      "logs --no-log-prefix sendlit-init": { stdout: BOOTSTRAP_LOG },
    });
    const result = await start(compose, config, new PlainUi((l) => lines.push(l)), {
      deliverySetupKey: "key",
      sendlit: okSendlit,
      probe: async () => false,
      publicWaitMs: 0,
    });
    expect(result).toEqual({ emailWorks: true, reachable: false });
    expect(lines.some((l) => l.startsWith("! The services are running"))).toBe(true);
    expect(lines.some((l) => l.includes("--local-certs"))).toBe(true);
  });

  test("names port 443 when plain HTTP answers but HTTPS doesn't", async () => {
    const lines: string[] = [];
    const probed: string[] = [];
    const { compose } = fakeCompose({
      "logs --no-log-prefix sendlit-init": { stdout: BOOTSTRAP_LOG },
    });
    const result = await start(compose, config, new PlainUi((l) => lines.push(l)), {
      deliverySetupKey: "key",
      sendlit: okSendlit,
      probe: async (url) => {
        probed.push(url);
        return url.startsWith("http:");
      },
      publicWaitMs: 0,
    });
    expect(result.reachable).toBe(false);
    expect(probed.at(-1)).toBe(`http://admin.${config.domain}/`);
    const warning = lines.find((l) => l.startsWith("! The services are running"));
    expect(warning).toContain("HTTPS on port 443 doesn't");
    expect(lines.some((l) => l.includes("--local-certs"))).toBe(false);
  });
});
