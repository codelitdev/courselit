import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseInstallFlags } from "../src/cli.ts";
import { ConfigError } from "../src/config.ts";
import {
  configFromFlags,
  loadPrevious,
  renderFiles,
  writeFiles,
} from "../src/install.ts";

const flags = parseInstallFlags([
  "--ci",
  "--domain",
  "example.com",
  "--admin-email",
  "owner@example.com",
  "--media",
  "rustfs",
  "--smtp-host",
  "smtp.example.net",
  "--email-from-address",
  "hello@example.com",
]);

describe("install --ci", () => {
  test("parses flags", () => {
    expect(flags).toMatchObject({
      ci: true,
      domain: "example.com",
      adminEmail: "owner@example.com",
    });
    expect(() => parseInstallFlags(["--nope"])).toThrow();
  });

  test("names every missing flag and variable", () => {
    expect(() =>
      configFromFlags("x", { media: "s3" }, {}, { metadata: null, env: new Map() }),
    ).toThrow(
      new ConfigError(
        "--ci needs: --s3-endpoint, --s3-region, COURSELIT_S3_ACCESS_KEY, COURSELIT_S3_SECRET_KEY, --s3-private-bucket, --s3-public-bucket, --s3-public-url, --domain, --admin-email, --smtp-host, --email-from-address",
      ),
    );
  });

  test("a known email provider fills in its SMTP host and username", () => {
    const config = configFromFlags(
      "x",
      {
        domain: "example.com",
        adminEmail: "owner@example.com",
        media: "rustfs",
        emailProvider: "resend",
        emailFromAddress: "no-reply@example.com",
      },
      { COURSELIT_SMTP_PASSWORD: "re_key" },
      { metadata: null, env: new Map() },
    );
    expect(config.smtp.host).toBe("smtp.resend.com");
    expect(config.smtp.user).toBe("resend");
  });

  test("a re-run needs only what changes, and keeps secrets and hand-added variables", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "courselit-cli-"));
    try {
      const env = { COURSELIT_SMTP_PASSWORD: "first" };
      const first = configFromFlags("x", flags, env, {
        metadata: null,
        env: new Map(),
      });
      await writeFiles(dir, renderFiles(first, { metadata: null, env: new Map() }));
      expect(statSync(path.join(dir, ".env")).mode & 0o777).toBe(0o600);
      const before = await loadPrevious(dir);

      const envPath = path.join(dir, ".env");
      await Bun.write(envPath, `${readFileSync(envPath, "utf8")}EXTRA=1\n`);
      const previous = await loadPrevious(dir);
      const again = configFromFlags("x", { ci: true, smtpPort: "2525" }, {}, previous);
      expect(again).toMatchObject({ domain: "example.com", media: { kind: "rustfs" } });
      expect(again.smtp).toMatchObject({ port: 2525, pass: "first" });
      await writeFiles(dir, renderFiles(again, previous));

      const after = await loadPrevious(dir);
      expect(after.env.get("AUTH_SECRET")).toBe(before.env.get("AUTH_SECRET")!);
      expect(after.env.get("STORAGE_SECRET_KEY")).toBe(
        before.env.get("STORAGE_SECRET_KEY")!,
      );
      expect(after.env.get("EMAIL_PORT")).toBe("2525");
      expect(after.env.get("EXTRA")).toBe("1");
      expect(after.metadata?.email.port).toBe(2525);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
