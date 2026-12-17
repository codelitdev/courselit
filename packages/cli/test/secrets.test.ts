import { describe, expect, test } from "bun:test";
import { ensureSecrets, secretKeys } from "../src/secrets.ts";

describe("secrets", () => {
  test("only the ones the media option uses", () => {
    expect(secretKeys("existing").some((k) => k.startsWith("MEDIALIT_"))).toBe(false);
    expect(secretKeys("s3")).toContain("MEDIALIT_BOOTSTRAP_API_KEY");
    expect(secretKeys("s3")).not.toContain("STORAGE_SECRET_KEY");
    expect(secretKeys("rustfs")).toContain("STORAGE_SECRET_KEY");
  });

  test("in the formats the services accept", () => {
    const s = ensureSecrets("rustfs", new Map());
    expect(s.SENDLIT_DELIVERY_SETUP_API_KEY).toMatch(/^sl_org_live_[A-Za-z0-9_-]{43}$/);
    expect(s.SENDLIT_TEAM_PROVISIONING_API_KEY).toMatch(
      /^sl_org_live_[A-Za-z0-9_-]{43}$/,
    );
    expect(s.MEDIALIT_BOOTSTRAP_API_KEY).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(
      Buffer.from(s.SENDLIT_ESP_CREDENTIALS_ENCRYPTION_KEY!, "base64"),
    ).toHaveLength(32);
    expect(Buffer.from(s.SENDLIT_SUPPRESSION_HASH_KEY!, "base64")).toHaveLength(32);
    expect(s.AUTH_SECRET!.length).toBeGreaterThanOrEqual(32);
    expect(s.COURSELIT_DB_PASSWORD).toMatch(/^[0-9a-f]+$/);
  });

  test("existing values are kept, and new ones differ each time", () => {
    const kept = ensureSecrets("rustfs", new Map([["AUTH_SECRET", "keep-me"]]));
    expect(kept.AUTH_SECRET).toBe("keep-me");
    expect(ensureSecrets("rustfs", new Map()).API_KEY_PEPPER).not.toBe(
      kept.API_KEY_PEPPER,
    );
  });
});
