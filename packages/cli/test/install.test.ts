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
import { IMAGES } from "../src/pins.ts";
import { buildMetadata } from "../src/render/metadata.ts";

const flags = parseInstallFlags([
  "--no-input",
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

describe("install without questions", () => {
  test("parses flags", () => {
    expect(flags).toMatchObject({
      noInput: true,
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
        "Missing answers: --s3-endpoint, --s3-region, COURSELIT_S3_ACCESS_KEY, COURSELIT_S3_SECRET_KEY, --s3-private-bucket, --s3-public-bucket, --s3-public-url, --domain, --admin-email, --smtp-host, --email-from-address. Without a terminal to ask on, every answer is a flag and every credential an environment variable; see `npx courselit@next install --help`.",
      ),
    );
  });

  test("--local-certs sticks to re-runs until --no-local-certs", () => {
    const base = {
      domain: "example.com",
      adminEmail: "owner@example.com",
      media: "rustfs",
      smtpHost: "smtp.example.com",
      emailFromAddress: "no-reply@example.com",
    };
    const none = { metadata: null, env: new Map() };
    const first = configFromFlags("x", { ...base, localCerts: true }, {}, none);
    expect(first.localCerts).toBe(true);
    const previous = {
      metadata: buildMetadata(first, IMAGES),
      env: new Map<string, string>(),
    };
    expect(configFromFlags("x", {}, {}, previous).localCerts).toBe(true);
    expect(
      configFromFlags("x", { noLocalCerts: true }, {}, previous).localCerts,
    ).toBeUndefined();
  });

  test("a re-run keeps what the S3 check found about object tags", () => {
    const first = configFromFlags(
      "x",
      {
        domain: "example.com",
        adminEmail: "owner@example.com",
        media: "s3",
        s3Endpoint: "https://s3.example.net",
        s3Region: "auto",
        s3PrivateBucket: "private",
        s3PublicBucket: "public",
        s3PublicUrl: "https://cdn.example.net",
        smtpHost: "smtp.example.com",
        emailFromAddress: "no-reply@example.com",
      },
      { COURSELIT_S3_ACCESS_KEY: "a", COURSELIT_S3_SECRET_KEY: "b" },
      { metadata: null, env: new Map() },
    );
    const checked = { ...first, media: { ...first.media, disableTagging: true } };
    const again = configFromFlags(
      "x",
      {},
      {},
      {
        metadata: buildMetadata(checked, IMAGES),
        env: new Map([
          ["S3_ACCESS_KEY", "a"],
          ["S3_SECRET_KEY", "b"],
        ]),
      },
    );
    expect(again.media).toMatchObject({ kind: "s3", disableTagging: true });
    expect(parseInstallFlags(["--no-backup"]).noBackup).toBe(true);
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
      const again = configFromFlags(
        "x",
        { noInput: true, smtpPort: "2525" },
        {},
        previous,
      );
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
