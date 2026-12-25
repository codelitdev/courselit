import { describe, expect, it } from "bun:test";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server.js";
import nextConfig from "./next.config";

describe("admin response headers", () => {
  it.each(["/", "/login", "/products", "/pages/pg_1/edit", "/no/such/page"])(
    "%s can't be shown in a frame",
    async (path) => {
      const response = await unstable_getResponseFromNextConfig({
        url: `https://admin.example.com${path}`,
        nextConfig,
      });
      expect(response.headers.get("content-security-policy")).toBe(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
    },
  );
});
