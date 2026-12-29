import { describe, expect, it } from "bun:test";
import { isStorefrontRequest } from "./storefront-identity.js";

describe("isStorefrontRequest", () => {
  it("accepts only the configured secret", () => {
    expect(isStorefrontRequest("s3cret", "s3cret")).toBe(true);
    expect(isStorefrontRequest("wrong!", "s3cret")).toBe(false);
    expect(isStorefrontRequest("s3cret-and-more", "s3cret")).toBe(false);
    expect(isStorefrontRequest(undefined, "s3cret")).toBe(false);
  });

  it("trusts nobody while no secret is configured", () => {
    expect(isStorefrontRequest("", "")).toBe(false);
    expect(isStorefrontRequest("", undefined)).toBe(false);
  });
});
