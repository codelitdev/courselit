import http from "node:http";
import https from "node:https";
import { type Compose, tail } from "./compose.ts";
import { ConfigError, hostnames, type InstallConfig } from "./config.ts";
import { NPX } from "./pins.ts";
import {
  organizationIdFromLogs,
  type SendlitRequest,
  sendlitThroughCompose,
  setupDelivery,
} from "./sendlit.ts";
import type { Ui } from "./ui.ts";

export interface StartOptions {
  /** The delivery setup key from `.env`. */
  deliverySetupKey: string;
  /** For tests: answers whether a URL responds. */
  probe?: (url: string) => Promise<boolean>;
  /** For tests: talk to SendLit without Docker. */
  sendlit?: SendlitRequest;
  /** How long to keep trying the public address, in milliseconds. */
  publicWaitMs?: number;
}

/** Pulls and starts the services, sets up SendLit and checks the public address. */
export interface StartResult {
  /** SendLit sent the test email, so the SMTP settings work. */
  emailWorks: boolean;
  /** The admin answered on its public address. */
  reachable: boolean;
}

export async function start(
  compose: Compose,
  config: InstallConfig,
  ui: Ui,
  opts: StartOptions,
): Promise<StartResult> {
  const result: StartResult = { emailWorks: false, reachable: false };
  await step(ui, "Downloading images", "Images downloaded", async () => {
    const pull = await compose(["pull", "--quiet"]);
    if (pull.code !== 0) {
      throw new ConfigError(`Couldn't download the images:\n${tail(pull.stderr)}`);
    }
  });

  await step(
    ui,
    "Starting the services. The first start sets up the databases and takes a few minutes",
    "Services started",
    async () => {
      const up = await compose(["up", "-d", "--wait", "--wait-timeout", "600"]);
      if (up.code !== 0) throw new ConfigError(await whyNotStarted(compose, up.stderr));
    },
  );

  await step(ui, "Setting up email in SendLit", "Email set up", async (spin) => {
    const logs = await compose(["logs", "--no-log-prefix", "sendlit-init"]);
    const organizationId = organizationIdFromLogs(logs.stdout);
    if (!organizationId) {
      throw new ConfigError(
        `SendLit's setup didn't report its organization:\n${tail(logs.stdout + logs.stderr)}`,
      );
    }
    const request =
      opts.sendlit ?? sendlitThroughCompose(compose, opts.deliverySetupKey);
    const delivery = await setupDelivery(
      request,
      organizationId,
      config.smtp,
      config.adminEmail,
    );
    if (!delivery.tested) {
      spin.error("The SMTP server didn't accept a test email");
      ui.warn(
        `${delivery.error}\nCourseLit uses this server for sign-in codes too. Fix the SMTP settings, then run the installer again.`,
      );
      return;
    }
    result.emailWorks = true;
    spin.stop(`Email set up. SendLit sent a test email to ${config.adminEmail}`);
  });

  const admin = `https://${hostnames(config).admin}`;
  await step(ui, `Checking ${admin}`, `${admin} is up`, async (spin) => {
    const probe = opts.probe ?? ((url: string) => responds(url, !config.localCerts));
    if (await keepTrying(() => probe(`${admin}/`), opts.publicWaitMs)) {
      result.reachable = true;
      return;
    }
    spin.error(`${admin} doesn't answer yet`);
    // Plain HTTP answering proves the internet reaches this server, so only
    // port 443 is blocked: cloud firewalls often open just 22 and 80.
    if (await probe(`http://${hostnames(config).admin}/`)) {
      ui.warn(
        "The services are running and port 80 answers, but HTTPS on port 443 doesn't. Open TCP port 443 in the server's firewall or your cloud provider's network settings; Amazon Lightsail, for one, opens only ports 22 and 80 by default. The certificate arrives on the first visit after that.",
      );
      return;
    }
    ui.warn(
      `The services are running, but the address doesn't answer from this server. Check that the DNS records point at this server and that ports 80 and 443 are open to the internet; the certificate arrives on the first visit after that.\nOn a computer behind a home or office router, such as a laptop, the internet can't reach it. To try CourseLit there, run: ${NPX} install --local-certs --domain 127.0.0.1`,
    );
  });
  return result;
}

/** Runs one step behind a spinner. A step that reports its own result stops the spinner itself. */
async function step(
  ui: Ui,
  doing: string,
  done: string,
  run: (spin: ReturnType<Ui["spinner"]>) => Promise<unknown>,
) {
  const spin = ui.spinner();
  spin.start(doing);
  let stopped = false;
  const wrapped = {
    start: spin.start,
    stop: (message: string) => {
      stopped = true;
      spin.stop(message);
    },
    error: (message: string) => {
      stopped = true;
      spin.error(message);
    },
  };
  try {
    await run(wrapped);
    if (!stopped) spin.stop(done);
  } catch (error) {
    if (!stopped) spin.error(`${doing.split(".")[0]} failed`);
    throw error;
  }
}

/** Names the services that didn't come up, with the end of their logs. */
async function whyNotStarted(compose: Compose, stderr: string): Promise<string> {
  const ps = await compose(["ps", "--all", "--format", "json"]);
  const services = ps.stdout
    .trim()
    .split("\n")
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [];
      }
    });
  const failed = services.filter(
    (s) =>
      s.Health === "unhealthy" ||
      (s.State === "exited" && s.ExitCode !== 0) ||
      s.State === "restarting",
  );
  if (failed.length === 0) return `The services didn't start:\n${tail(stderr)}`;
  const parts = [
    `These services didn't start: ${failed.map((s) => s.Service).join(", ")}.`,
  ];
  for (const service of failed) {
    const logs = await compose([
      "logs",
      "--no-log-prefix",
      "--tail",
      "15",
      service.Service,
    ]);
    parts.push(`\n${service.Service}:\n${tail(logs.stdout + logs.stderr)}`);
  }
  parts.push(
    "\nSee everything with `docker compose logs` in the installation directory.",
  );
  return parts.join("\n");
}

async function keepTrying(check: () => Promise<boolean>, waitMs = 60_000) {
  const until = Date.now() + waitMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

/**
 * Whether the URL answers below 500; a redirect to HTTPS counts. With
 * `--local-certs` Caddy's own authority signs the certificate, which this
 * machine needn't trust.
 */
function responds(url: string, verifyCertificate: boolean): Promise<boolean> {
  const client = url.startsWith("http:") ? http : https;
  return new Promise((resolve) => {
    const request = client.get(
      url,
      { rejectUnauthorized: verifyCertificate, timeout: 10_000 },
      (response) => {
        response.resume();
        resolve((response.statusCode ?? 500) < 500);
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(false));
  });
}
