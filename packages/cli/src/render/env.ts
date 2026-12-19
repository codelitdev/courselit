import type { InstallConfig } from "../config.ts";
import { type EnvMap, type EnvSection, renderEnvFile } from "../env-file.ts";
import { CLI_VERSION } from "../pins.ts";

/**
 * `.env` holds the generated secrets and the credentials the user entered.
 * Everything else is written into docker-compose.yml directly.
 */
export function renderEnv(
  config: InstallConfig,
  secrets: Record<string, string>,
  existing: EnvMap = new Map(),
): string {
  const s = (key: string): [string, string] => {
    const value = secrets[key];
    if (value === undefined) throw new Error(`Secret ${key} was not generated`);
    return [key, value];
  };
  const has = (key: string) => key in secrets;

  const sections: EnvSection[] = [
    {
      comment: [
        "Secrets. Changing AUTH_SECRET signs everybody out, changing API_KEY_PEPPER",
        "breaks every API key, and changing an encryption key makes the data it",
        "encrypted unreadable. Keep this file, and back it up with the databases.",
      ],
      entries: [
        s("AUTH_SECRET"),
        s("API_KEY_PEPPER"),
        s("INTEGRATIONS_ENCRYPTION_KEY"),
        s("STOREFRONT_REVALIDATE_SECRET"),
      ],
    },
    {
      comment: ["PostgreSQL: the superuser, and one login per product database."],
      entries: [
        s("POSTGRES_PASSWORD"),
        s("COURSELIT_DB_PASSWORD"),
        s("SENDLIT_DB_PASSWORD"),
        ...(has("MEDIALIT_DB_PASSWORD") ? [s("MEDIALIT_DB_PASSWORD")] : []),
      ],
    },
    {
      comment: [
        "Email. One SMTP account sends CourseLit's own mail (sign-in codes,",
        "receipts, notifications) and, through SendLit, the schools' marketing mail.",
      ],
      entries: [
        ["EMAIL_HOST", config.smtp.host],
        ["EMAIL_PORT", String(config.smtp.port)],
        ["EMAIL_USER", config.smtp.user],
        ["EMAIL_PASS", config.smtp.pass],
        ["EMAIL_FROM_NAME", config.smtp.fromName],
        ["EMAIL_FROM_ADDRESS", config.smtp.fromAddress],
      ],
    },
    {
      comment: [
        "SendLit. The two organization keys are registered when SendLit first",
        "starts; CourseLit uses the team provisioning key.",
      ],
      entries: [
        s("SENDLIT_AUTH_SECRET"),
        s("SENDLIT_PIXEL_SIGNING_SECRET"),
        s("SENDLIT_ESP_CREDENTIALS_ENCRYPTION_KEY"),
        s("SENDLIT_SUPPRESSION_HASH_KEY"),
        s("SENDLIT_DELIVERY_SETUP_API_KEY"),
        s("SENDLIT_TEAM_PROVISIONING_API_KEY"),
      ],
    },
    mediaSection(config, s),
  ];

  return renderEnvFile(
    [
      `Written by \`courselit install\` ${CLI_VERSION}. Running it again keeps the`,
      "secrets and any variable you add at the end, and rewrites the rest from",
      "your answers. This file holds credentials: keep it readable only by you.",
    ],
    sections,
    existing,
  );
}

function mediaSection(
  config: InstallConfig,
  s: (key: string) => [string, string],
): EnvSection {
  const media = config.media;
  switch (media.kind) {
    case "existing":
      return {
        comment: ["Media: an existing MediaLit server."],
        entries: [
          ["MEDIALIT_SERVER", media.server],
          ["MEDIALIT_APIKEY", media.apiKey],
        ],
      };
    case "rustfs":
      return {
        comment: [
          "Media: MediaLit with RustFS. MediaLit creates its owner and this API key",
          "at start; CourseLit uses the same key.",
        ],
        entries: [
          s("MEDIALIT_AUTH_SECRET"),
          s("MEDIALIT_BOOTSTRAP_API_KEY"),
          s("STORAGE_ACCESS_KEY"),
          s("STORAGE_SECRET_KEY"),
        ],
      };
    case "s3":
      return {
        comment: [
          "Media: MediaLit with a hosted S3 provider. MediaLit creates its owner and",
          "this API key at start; CourseLit uses the same key.",
        ],
        entries: [
          s("MEDIALIT_AUTH_SECRET"),
          s("MEDIALIT_BOOTSTRAP_API_KEY"),
          ["S3_ENDPOINT", media.endpoint],
          ["S3_REGION", media.region],
          ["S3_ACCESS_KEY", media.accessKey],
          ["S3_SECRET_KEY", media.secretKey],
          ["S3_PRIVATE_BUCKET", media.privateBucket],
          ["S3_PUBLIC_BUCKET", media.publicBucket],
          ["S3_PUBLIC_URL", media.publicUrl],
          // Set when the installer's check found the provider refuses object tags.
          ["S3_DISABLE_TAGGING", media.disableTagging ? "true" : ""],
        ],
      };
  }
}
