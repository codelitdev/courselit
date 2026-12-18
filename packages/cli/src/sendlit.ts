import type { Compose } from "./compose.ts";
import { ConfigError, type SmtpSettings } from "./config.ts";

/**
 * SendLit sends the schools' marketing email through the same SMTP server as
 * CourseLit's own email. With no dashboard bundled, the installer registers
 * that server through SendLit's API, with the delivery setup key that
 * `sendlit-init` registered.
 */

export type SendlitRequest = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: any }>;

/** The name of the SMTP server the installer manages in SendLit. */
export const ESP_NAME = "CourseLit SMTP";

// Runs inside the SendLit container, so the API stays off the public network.
// The request, key included, comes on stdin rather than the command line.
const REQUEST_SCRIPT = `
const r = JSON.parse(await Bun.stdin.text());
const res = await fetch("http://localhost:4000" + r.path, {
  method: r.method,
  headers: { authorization: "Bearer " + r.key, "content-type": "application/json" },
  body: r.body === undefined ? undefined : JSON.stringify(r.body),
});
const text = await res.text();
let body = text;
try { body = JSON.parse(text); } catch {}
console.log(JSON.stringify({ status: res.status, body }));
`;

export function sendlitThroughCompose(compose: Compose, key: string): SendlitRequest {
  return async (method, path, body) => {
    const result = await compose(
      ["exec", "-T", "sendlit", "bun", "-e", REQUEST_SCRIPT],
      {
        input: JSON.stringify({ method, path, body, key }),
      },
    );
    const line = result.stdout.trim().split("\n").at(-1) ?? "";
    try {
      return JSON.parse(line);
    } catch {
      throw new ConfigError(
        `Couldn't reach SendLit's API: ${(result.stderr || result.stdout).trim()}`,
      );
    }
  };
}

/**
 * `sendlit-init` logs the organization it set up on every run; SendLit has no
 * endpoint that tells an organization key its organization.
 */
export function organizationIdFromLogs(logs: string): string | undefined {
  let found: string | undefined;
  for (const line of logs.split("\n")) {
    const start = line.indexOf("{");
    if (start < 0) continue;
    try {
      const entry = JSON.parse(line.slice(start));
      if (typeof entry?.organizationId === "string") found = entry.organizationId;
    } catch {}
  }
  return found;
}

export interface DeliveryResult {
  /** Whether SendLit sent the test email to the admin. */
  tested: boolean;
  error?: string;
}

/**
 * Creates or updates the SMTP server, sends a test email to the admin,
 * activates it and makes it every school's default. Safe to run again.
 */
export async function setupDelivery(
  request: SendlitRequest,
  organizationId: string,
  smtp: SmtpSettings,
  adminEmail: string,
): Promise<DeliveryResult> {
  const base = `/organizations/${organizationId}`;
  const expect = (
    step: string,
    response: { status: number; body: any },
    ok: number[] = [200, 201],
  ) => {
    if (!ok.includes(response.status)) {
      const reason =
        typeof response.body === "object" && response.body?.error
          ? response.body.error
          : JSON.stringify(response.body);
      throw new ConfigError(
        `SendLit refused to ${step} (${response.status}: ${reason}).`,
      );
    }
    return response.body;
  };

  const settings = {
    provider: "smtp",
    host: smtp.host,
    port: smtp.port,
    secure: false,
    username: smtp.user,
    password: smtp.pass,
    fromName: smtp.fromName,
    fromEmail: smtp.fromAddress,
  };
  const list = expect("list its email servers", await request("GET", `${base}/esps`));
  const items: any[] = Array.isArray(list) ? list : (list?.items ?? []);
  const existing = items.find(
    (esp) => esp.name === ESP_NAME && esp.status !== "retired",
  );
  const esp = existing
    ? expect(
        "update the SMTP server",
        await request("PATCH", `${base}/esps/${existing.espId}`, settings),
      )
    : expect(
        "add the SMTP server",
        await request("POST", `${base}/esps`, { name: ESP_NAME, ...settings }),
      );

  const test = await request("POST", `${base}/esps/${esp.espId}/test`, {
    to: adminEmail,
  });
  if (test.status !== 200 || !test.body?.success) {
    return {
      tested: false,
      error: test.body?.error ?? `SendLit answered ${test.status}`,
    };
  }

  if (esp.status !== "active") {
    expect(
      "turn on the SMTP server",
      await request("POST", `${base}/esps/${esp.espId}/activate`),
    );
  }
  expect(
    "make the SMTP server the default",
    await request("PUT", `${base}/delivery-policy`, {
      defaultEspId: esp.espId,
      autoGrantDefaultEsp: true,
    }),
  );
  return { tested: true };
}
