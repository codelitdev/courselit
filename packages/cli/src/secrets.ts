import { randomBytes } from "node:crypto";
import type { MediaKind } from "./config.ts";
import type { EnvMap } from "./env-file.ts";

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const base64url = (bytes: number) => randomBytes(bytes).toString("base64url");
const base64 = (bytes: number) => randomBytes(bytes).toString("base64");

/**
 * Every secret the installation needs, by `.env` key, and how to make it.
 * Database passwords are hex so they need no escaping in connection URLs.
 */
const GENERATORS = {
  POSTGRES_PASSWORD: () => hex(24),
  COURSELIT_DB_PASSWORD: () => hex(24),
  SENDLIT_DB_PASSWORD: () => hex(24),
  MEDIALIT_DB_PASSWORD: () => hex(24),
  AUTH_SECRET: () => base64url(48),
  API_KEY_PEPPER: () => base64url(48),
  INTEGRATIONS_ENCRYPTION_KEY: () => base64url(48),
  // Lets the API tell the storefront to drop a school's cached pages.
  STOREFRONT_REVALIDATE_SECRET: () => base64url(32),
  // MediaLit: at least 43 URL-safe characters.
  MEDIALIT_AUTH_SECRET: () => base64url(48),
  MEDIALIT_BOOTSTRAP_API_KEY: () => `ml_live_${hex(32)}`,
  // RustFS credentials.
  STORAGE_ACCESS_KEY: () => hex(10),
  STORAGE_SECRET_KEY: () => hex(20),
  SENDLIT_AUTH_SECRET: () => base64url(48),
  SENDLIT_PIXEL_SIGNING_SECRET: () => base64url(48),
  // SendLit decodes these two as 32 bytes of base64.
  SENDLIT_ESP_CREDENTIALS_ENCRYPTION_KEY: () => base64(32),
  SENDLIT_SUPPRESSION_HASH_KEY: () => base64(32),
  // SendLit organization keys: `sl_org_live_` and 43 base64url characters.
  SENDLIT_DELIVERY_SETUP_API_KEY: () => `sl_org_live_${base64url(32)}`,
  SENDLIT_TEAM_PROVISIONING_API_KEY: () => `sl_org_live_${base64url(32)}`,
} as const;

export type SecretKey = keyof typeof GENERATORS;

const MEDIALIT_SECRETS: SecretKey[] = [
  "MEDIALIT_DB_PASSWORD",
  "MEDIALIT_AUTH_SECRET",
  "MEDIALIT_BOOTSTRAP_API_KEY",
];

/** The secrets an installation with this media option uses. */
export function secretKeys(media: MediaKind): SecretKey[] {
  return (Object.keys(GENERATORS) as SecretKey[]).filter((key) => {
    if (MEDIALIT_SECRETS.includes(key)) return media !== "existing";
    if (key.startsWith("STORAGE_")) return media === "rustfs";
    return true;
  });
}

/**
 * The secrets for this media option. Values already in `.env` are kept, so a
 * re-run never signs people out, breaks API keys or loses encrypted data.
 */
export function ensureSecrets(
  media: MediaKind,
  existing: EnvMap,
): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const key of secretKeys(media)) {
    secrets[key] = existing.get(key) || GENERATORS[key]();
  }
  return secrets;
}
