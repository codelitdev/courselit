import { describe, expect, test } from "bun:test";
import { checkConfig } from "../src/config.ts";
import {
  ESP_NAME,
  organizationIdFromLogs,
  type SendlitRequest,
  setupDelivery,
} from "../src/sendlit.ts";
import { configWith, MEDIA } from "./fixtures.ts";

const config = checkConfig(configWith(MEDIA.rustfs));

/** A SendLit that records calls and answers from a table. */
function fakeSendlit(answers: Record<string, { status: number; body: any }>): {
  request: SendlitRequest;
  calls: string[];
  bodies: unknown[];
} {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const request: SendlitRequest = async (method, path, body) => {
    const key = `${method} ${path}`;
    calls.push(key);
    bodies.push(body);
    return answers[key] ?? { status: 200, body: {} };
  };
  return { request, calls, bodies };
}

const ORG = "/organizations/org_1";

describe("SendLit setup", () => {
  test("finds the organization in sendlit-init's log", () => {
    const logs = [
      "$ bun apps/api/src/db/migrate.ts",
      '{"level":30,"msg":"Migrations complete"}',
      '{"level":30,"userId":"u1","organizationId":"org_1","msg":"Initial organization bootstrap completed"}',
    ].join("\n");
    expect(organizationIdFromLogs(logs)).toBe("org_1");
    expect(organizationIdFromLogs("no json here")).toBeUndefined();
  });

  test("a first run adds the SMTP server, tests, activates and makes it the default", async () => {
    const sendlit = fakeSendlit({
      [`GET ${ORG}/esps`]: { status: 200, body: { items: [] } },
      [`POST ${ORG}/esps`]: { status: 201, body: { espId: "esp_1", status: "draft" } },
      [`POST ${ORG}/esps/esp_1/test`]: { status: 200, body: { success: true } },
    });
    const result = await setupDelivery(
      sendlit.request,
      "org_1",
      config.smtp,
      config.adminEmail,
    );
    expect(result).toEqual({ tested: true });
    expect(sendlit.calls).toEqual([
      `GET ${ORG}/esps`,
      `POST ${ORG}/esps`,
      `POST ${ORG}/esps/esp_1/test`,
      `POST ${ORG}/esps/esp_1/activate`,
      `PUT ${ORG}/delivery-policy`,
    ]);
    expect(sendlit.bodies[1]).toMatchObject({
      name: ESP_NAME,
      provider: "smtp",
      host: config.smtp.host,
      secure: false,
      fromEmail: config.smtp.fromAddress,
    });
    expect(sendlit.bodies[2]).toEqual({ to: config.adminEmail });
    expect(sendlit.bodies[4]).toEqual({
      defaultEspId: "esp_1",
      autoGrantDefaultEsp: true,
    });
  });

  test("a re-run updates the same server and doesn't activate it twice", async () => {
    const sendlit = fakeSendlit({
      [`GET ${ORG}/esps`]: {
        status: 200,
        body: { items: [{ espId: "esp_1", name: ESP_NAME, status: "active" }] },
      },
      [`PATCH ${ORG}/esps/esp_1`]: {
        status: 200,
        body: { espId: "esp_1", status: "active" },
      },
      [`POST ${ORG}/esps/esp_1/test`]: { status: 200, body: { success: true } },
    });
    await setupDelivery(sendlit.request, "org_1", config.smtp, config.adminEmail);
    expect(sendlit.calls).not.toContain(`POST ${ORG}/esps`);
    expect(sendlit.calls).not.toContain(`POST ${ORG}/esps/esp_1/activate`);
    expect(sendlit.calls).toContain(`PATCH ${ORG}/esps/esp_1`);
  });

  test("a failed test email stops before activating", async () => {
    const sendlit = fakeSendlit({
      [`GET ${ORG}/esps`]: { status: 200, body: { items: [] } },
      [`POST ${ORG}/esps`]: { status: 201, body: { espId: "esp_1", status: "draft" } },
      [`POST ${ORG}/esps/esp_1/test`]: {
        status: 502,
        body: { success: false, error: "Invalid login" },
      },
    });
    const result = await setupDelivery(
      sendlit.request,
      "org_1",
      config.smtp,
      config.adminEmail,
    );
    expect(result).toEqual({ tested: false, error: "Invalid login" });
    expect(sendlit.calls.at(-1)).toBe(`POST ${ORG}/esps/esp_1/test`);
  });

  test("a refusal names the step and SendLit's reason", async () => {
    const sendlit = fakeSendlit({
      [`GET ${ORG}/esps`]: {
        status: 403,
        body: { error: "organization_esp_permission_required" },
      },
    });
    await expect(
      setupDelivery(sendlit.request, "org_1", config.smtp, config.adminEmail),
    ).rejects.toThrow(
      "SendLit refused to list its email servers (403: organization_esp_permission_required).",
    );
  });
});
