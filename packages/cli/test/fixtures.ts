import type { InstallConfig, MediaChoice } from "../src/config.ts";

export const MEDIA: Record<MediaChoice["kind"], MediaChoice> = {
  existing: {
    kind: "existing",
    server: "https://media.example.net",
    apiKey: "existing-key",
  },
  rustfs: { kind: "rustfs" },
  s3: {
    kind: "s3",
    endpoint: "https://account.r2.example.net",
    region: "auto",
    accessKey: "access-key",
    secretKey: "secret/key+1",
    privateBucket: "school-private",
    publicBucket: "school-public",
    publicUrl: "https://cdn.example.net",
  },
};

export function configWith(
  media: MediaChoice,
  extra: Partial<InstallConfig> = {},
): InstallConfig {
  return {
    name: "test",
    domain: "example.com",
    adminEmail: "owner@example.com",
    media,
    smtp: {
      provider: "postmark",
      host: "smtp.example.net",
      port: 587,
      user: "smtp-user",
      pass: `p'a$s"w\\rd #1`,
      fromName: "Example Academy",
      fromAddress: "hello@example.com",
    },
    ...extra,
  };
}
