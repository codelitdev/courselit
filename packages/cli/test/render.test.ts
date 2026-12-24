import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkConfig, type MediaKind } from "../src/config.ts";
import { parseEnvFile } from "../src/env-file.ts";
import { renderFiles, writeFiles } from "../src/install.ts";
import { IMAGES } from "../src/pins.ts";
import { renderCompose } from "../src/render/compose.ts";
import { configWith, MEDIA } from "./fixtures.ts";

const empty = { metadata: null, env: new Map() };
const kinds: MediaKind[] = ["existing", "rustfs", "s3"];

const services = (compose: string) =>
  [...compose.split("\nvolumes:")[0]!.matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]);

describe("generated files", () => {
  test("services for each media option", () => {
    const base = [
      "postgres",
      "db-init",
      "redis",
      "courselit-migrate",
      "api",
      "worker",
      "admin",
      "storefront",
      "sendlit-init",
      "sendlit",
      "caddy",
    ];
    const media = ["medialit-migrate", "medialit", "medialit-worker"];
    const of = (kind: MediaKind) =>
      services(
        renderFiles(configWith(MEDIA[kind]), empty)["docker-compose.yml"],
      ).sort();
    expect(of("existing")).toEqual([...base].sort());
    expect(of("s3")).toEqual([...base, ...media].sort());
    expect(of("rustfs")).toEqual([...base, ...media, "storage", "storage-init"].sort());
  });

  test.each(kinds)("%s: credentials stay in .env", (kind) => {
    const files = renderFiles(configWith(MEDIA[kind]), empty);
    const env = parseEnvFile(files[".env"]);
    const credentials = [...env].filter(([key]) => /SECRET|PASS|KEY|PEPPER/.test(key));
    expect(credentials.length).toBeGreaterThan(10);
    for (const [key, value] of credentials) {
      for (const [name, content] of Object.entries(files)) {
        if (name !== ".env")
          expect(content.includes(value), `${key} in ${name}`).toBe(false);
      }
    }
    expect(env.get("EMAIL_PASS")).toBe(configWith(MEDIA[kind]).smtp.pass);
  });

  test("pins every image", () => {
    const compose = renderFiles(configWith(MEDIA.rustfs), empty)["docker-compose.yml"];
    const used = [...compose.matchAll(/^ {4}image: "([^"]+)"$/gm)].map((m) => m[1]);
    expect(new Set(used)).toEqual(new Set(Object.values(IMAGES)));
    for (const image of used) expect(image).toMatch(/:[\w.-]+$/);
  });

  test("the API is the only school-level setting: one school, by the admin email", () => {
    const compose = renderFiles(configWith(MEDIA.existing), empty)[
      "docker-compose.yml"
    ];
    expect(compose).toContain('BILLING_MODE: "oss"');
    expect(compose).toContain('SUPER_ADMIN_EMAIL: "owner@example.com"');
    expect(compose).toContain('MEDIALIT_SERVER: "${MEDIALIT_SERVER:?');
  });

  test("Caddy: fixed hostnames, the bare-domain redirect, and on-demand TLS checked with the API", () => {
    const caddy = renderFiles(configWith(MEDIA.rustfs), empty).Caddyfile;
    expect(caddy).toContain("redir https://admin.example.com{uri} permanent");
    expect(caddy).toContain("rewrite * /v1/public/resolve-host?host={query.domain}");
    expect(caddy).toContain("files.example.com {\n\treverse_proxy storage:9000\n}");
    expect(caddy).toContain(
      "api.example.com {\n\trequest_body {\n\t\tmax_size 1MB\n\t}\n",
    );
    const noFiles = renderFiles(configWith(MEDIA.existing), empty).Caddyfile;
    expect(noFiles).not.toContain("media.example.com");
    expect(noFiles).not.toContain("files.example.com");
  });

  test("courselit.json has the answers but no credentials", () => {
    const json = JSON.parse(renderFiles(configWith(MEDIA.s3), empty)["courselit.json"]);
    expect(json.media).toEqual({
      kind: "s3",
      endpoint: MEDIA.s3.kind === "s3" ? MEDIA.s3.endpoint : "",
      region: "auto",
      privateBucket: "school-private",
      publicBucket: "school-public",
      publicUrl: "https://cdn.example.net",
    });
    expect(JSON.stringify(json)).not.toContain("secret/key");
    expect(JSON.stringify(json)).not.toContain(configWith(MEDIA.s3).smtp.pass);
  });

  const hasCompose = spawnSync("docker", ["compose", "version"]).status === 0;
  test.skipIf(!hasCompose).each(kinds)(
    "%s: Docker Compose accepts the files",
    async (kind) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "courselit-cli-"));
      try {
        const config = configWith(MEDIA[kind]);
        await writeFiles(dir, renderFiles(config, empty));
        const out = execFileSync("docker", ["compose", "config", "--format", "json"], {
          cwd: dir,
          encoding: "utf8",
        });
        const resolved = JSON.parse(out).services;
        const fromCompose = (value: string) => value.replaceAll("$$", "$");
        expect(fromCompose(resolved.api.environment.EMAIL_PASS)).toBe(config.smtp.pass);
        expect(resolved.api.environment.EMAIL_FROM).toBe(
          "Example Academy <hello@example.com>",
        );
        expect(resolved.sendlit.environment.BOOTSTRAP_DELIVERY_SETUP_API_KEY).toBe("");
        expect(
          resolved["sendlit-init"].environment.BOOTSTRAP_DELIVERY_SETUP_API_KEY,
        ).toMatch(/^sl_org_live_/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("--local-certs", () => {
  test("services that call public hostnames trust Caddy's own authority", () => {
    const local = renderCompose(
      checkConfig(configWith(MEDIA.rustfs, { localCerts: true })),
      IMAGES,
    );
    expect(local).toContain("  local-ca:\n");
    expect(local.match(/NODE_EXTRA_CA_CERTS: "\/local-ca\/root.crt"/g)).toHaveLength(3);
    expect(local.match(/- local-ca:\/local-ca:ro/g)).toHaveLength(5);

    const normal = renderCompose(checkConfig(configWith(MEDIA.rustfs)), IMAGES);
    expect(normal).not.toContain("local-ca");
    expect(normal).not.toContain("NODE_EXTRA_CA_CERTS");
  });
});
