import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const monorepoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

const nextConfig: NextConfig = {
  output: "standalone",
  // Extra hostnames allowed to load dev assets, e.g. a tailnet name.
  allowedDevOrigins: process.env.ALLOWED_DEV_ORIGINS?.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  outputFileTracingRoot: monorepoRoot,
  async headers() {
    return [
      {
        // Browsers must always check for a new service worker.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
  // How long a cached page nobody has visited may still be shown once before it
  // is rendered again. Staff changes clear pages at once; this covers what
  // changes with time, such as past events.
  expireTime: 3600,
  experimental: {
    // Cached pages stay in memory, where the oldest make room. On disk they
    // would never be removed, and anyone can ask for made-up addresses.
    isrFlushToDisk: false,
  },
  transpilePackages: [
    "@codelitdev/design-system",
    "@courselit/page-blocks",
    "@frontlit/page-builder",
  ],
};

export default nextConfig;
