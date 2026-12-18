import pkg from "../package.json" with { type: "json" };

/** The CLI carries the product version and installs CourseLit images of that version. */
export const CLI_VERSION: string = pkg.version;

/**
 * How users run this CLI. Pre-releases are published under npm's `next`
 * tag, so `npx courselit` alone would run the `latest` release instead.
 */
export const NPX = CLI_VERSION.includes("-") ? "npx courselit@next" : "npx courselit";

/** Gets a fresh Linux server ready (Docker, Compose, Node.js), then runs `install`. */
export const SETUP_SCRIPT =
  "curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash";

/**
 * The images this CLI release installs. MediaLit and SendLit are a set known
 * to work with this CourseLit version; RustFS is the exact version MediaLit's
 * integration tests run against. See docs/cli.md, section 2.
 */
export const IMAGES = {
  courselitApi: `codelit/courselit-api:${CLI_VERSION}`,
  courselitAdmin: `codelit/courselit-admin:${CLI_VERSION}`,
  courselitStorefront: `codelit/courselit-storefront:${CLI_VERSION}`,
  // v0.10.2 is the first release that works with RustFS (codelitdev/medialit#381);
  // v0.10.3 adds the storage check the installer runs (codelitdev/medialit#384).
  medialit: "codelit/medialit:v0.10.3",
  sendlit: "codelit/sendlit:v0.0.0",
  rustfs: "rustfs/rustfs:1.0.7",
  postgres: "postgres:17",
  redis: "redis:7",
  caddy: "caddy:2",
};

export type ImageSet = { [K in keyof typeof IMAGES]: string };
