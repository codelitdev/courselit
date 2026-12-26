import http from "node:http";

if (!process.env.NO_PROXY?.includes("127.0.0.1")) {
  process.env.NO_PROXY = process.env.NO_PROXY
    ? `${process.env.NO_PROXY},127.0.0.1,localhost`
    : "127.0.0.1,localhost";
  process.env.no_proxy = process.env.NO_PROXY;
}

import { createObservability, type Observability } from "@codelitdev/observability";
import { type Clock, frozenClock, systemClock } from "@codelitdev/platform";
import type { PGlite } from "@electric-sql/pglite";
import { toNodeHandler } from "better-auth/node";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { Pool } from "pg";
import type { Logger } from "pino";
import { createAdminAuth } from "./auth/better-auth.js";
import {
  type BillingBundle,
  composeBilling,
  rebindFakeProviderMemory,
} from "./billing.js";
import { migrationsFolder } from "./db/migrate.js";
import * as billingSchema from "./db/schema/billing.generated.js";
import * as schema from "./db/schema/index.js";
import type { DispatchDeps } from "./deps.js";
import { createGifClientFromEnv, DisabledGifClient, type GifClient } from "./gifs.js";
import {
  createSupportChatClientFromEnv,
  DisabledSupportChatClient,
  type SupportChatClient,
} from "./support-chat.js";
import { type MediaLitClient, MemoryMediaLitClient } from "./media.js";
import { createMediaLitClientFromEnv } from "./media-lit-client.js";
import type { PaymentProvider } from "./payments.js";
import {
  TELEMETRY_IDENTIFIER_KEYS,
  TELEMETRY_PROPERTY_ALLOWLIST,
} from "./permissions.js";
import { superAdminEmail } from "./schools.js";
import { sendLitConfig } from "./sendlit-client.js";
import {
  createStorefrontCacheFromEnv,
  type StorefrontCache,
} from "./storefront-cache.js";
import type { AppDb } from "./types.js";
import { createUnsplashClientFromEnv, type UnsplashClient } from "./unsplash.js";
import {
  configurePlanLimits,
  type PlanLimitsConfig,
  readPlanLimits,
} from "./plan-limits-config.js";

export type Runtime = DispatchDeps & {
  client: PGlite | Pool;
  logger: Logger;
  authServer: http.Server | null;
  close(): Promise<void>;
};

let migratedDataDir: Promise<Blob> | null = null;

/**
 * A PGlite data directory with every migration applied, built once per
 * process. Migrating a fresh PGlite takes seconds, and the tests create one
 * database per test, so each runtime starts from a copy of this instead.
 */
function migratedPgliteDataDir(): Promise<Blob> {
  migratedDataDir ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const template = new PGlite();
    try {
      await migrate(drizzle(template), { migrationsFolder });
      // Without it, every copy would replay the migrations from the WAL.
      await template.exec("CHECKPOINT");
      return await template.dumpDataDir("none");
    } finally {
      await template.close();
    }
  })().catch((error: unknown) => {
    migratedDataDir = null;
    throw error;
  });
  return migratedDataDir;
}

/**
 * Auth-server ports this process has handed out. better-auth caches each JWKS
 * URL's keys for minutes, so a later test runtime that the OS gives an earlier
 * runtime's port would verify its tokens against the earlier runtime's keys.
 */
const usedAuthServerPorts = new Set<number>();

type BoundPort<T> = { port: number; close(): Promise<void>; server?: T };

/** Binds until it gets a port not in `usedPorts`, holding rejected ones open meanwhile. */
export async function bindUnusedPort<T>(
  bind: () => Promise<BoundPort<T>>,
  usedPorts: Set<number>,
  maxAttempts = 20,
): Promise<BoundPort<T>> {
  const held: BoundPort<T>[] = [];
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const bound = await bind();
      if (!usedPorts.has(bound.port)) {
        usedPorts.add(bound.port);
        return bound;
      }
      held.push(bound);
    }
    throw new Error("auth_listen_failed");
  } finally {
    await Promise.all(held.map((bound) => bound.close()));
  }
}

export async function createPgliteRuntime(options: {
  clock?: Clock;
  apiKeyPepper?: string;
  serviceName?: string;
  publicApiUrl?: string;
  webOrigin?: string;
  logger?: Logger;
  observability?: Observability;
  authSecret?: string;
  billingMode?: "cloud" | "oss";
  /** Plan limits to use instead of the `PLAN_*` environment variables. */
  planLimits?: PlanLimitsConfig;
  mediaLit?: MediaLitClient;
  unsplash?: UnsplashClient;
  gifs?: GifClient;
  supportChat?: SupportChatClient;
  paymentProvider?: PaymentProvider;
  storefrontCache?: StorefrontCache;
}): Promise<Runtime> {
  const { PGlite } = await import("@electric-sql/pglite");
  const client = new PGlite({ loadDataDir: await migratedPgliteDataDir() });
  const db = drizzle(client, {
    schema: { ...schema, ...billingSchema },
  }) as AppDb;
  const clock = options.clock ?? systemClock;
  const billingMode = options.billingMode ?? "cloud";
  let handler: ReturnType<typeof toNodeHandler> | undefined;
  let authServer: http.Server | null = null;
  let publicApiUrl = options.publicApiUrl;
  if (!publicApiUrl) {
    const serve: http.RequestListener = (req, res) => {
      if (!handler) {
        res.statusCode = 503;
        res.end();
        return;
      }
      void handler(req, res);
    };
    const bound = await bindUnusedPort(async () => {
      const candidate = http.createServer(serve);
      await new Promise<void>((resolve) => {
        candidate.listen(0, "127.0.0.1", () => resolve());
      });
      const address = candidate.address();
      if (!address || typeof address === "string") {
        throw new Error("auth_listen_failed");
      }
      return {
        server: candidate,
        port: address.port,
        close: () => new Promise<void>((resolve) => candidate.close(() => resolve())),
      };
    }, usedAuthServerPorts);
    authServer = bound.server ?? null;
    publicApiUrl = `http://127.0.0.1:${bound.port}`;
  }
  const webOrigin = options.webOrigin ?? publicApiUrl;
  if (billingMode === "cloud") {
    configurePlanLimits(options.planLimits ?? readPlanLimits(process.env));
  }
  const billing = await composeBilling(db, clock, {
    mode: billingMode,
    webOrigin,
  });
  const auth = createAdminAuth({
    db,
    publicApiUrl,
    webOrigin,
    secret: options.authSecret ?? "test-secret-that-is-at-least-thirty-two-characters",
  });
  const adminHandler = toNodeHandler(auth.auth);
  handler = async (req, res) => {
    await adminHandler(req, res);
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const urlString =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (publicApiUrl && urlString.startsWith(publicApiUrl)) {
      const req = input instanceof Request ? input : new Request(input, init);
      return auth.auth.handler(req);
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;
  const importTables = await client.query(
    "select tablename from pg_tables where schemaname = 'public'",
  );
  if (importTables.rows.length === 0) {
    throw new Error("migrations_did_not_create_tables");
  }
  const observability =
    options.observability ??
    createObservability({
      serviceName: options.serviceName ?? "courselit-api",
      environment: "test",
      logs: { level: "silent" },
      contextPolicy: {
        propertyAllowlist: TELEMETRY_PROPERTY_ALLOWLIST,
        identifierKeys: TELEMETRY_IDENTIFIER_KEYS,
      },
    });
  return {
    client,
    db,
    clock,
    apiKeyPepper: options.apiKeyPepper ?? "test-pepper-please-rotate",
    billing,
    billingMode,
    mediaLit: options.mediaLit ?? new MemoryMediaLitClient(() => clock.now()),
    unsplash: options.unsplash ?? createUnsplashClientFromEnv(),
    gifs: options.gifs ?? new DisabledGifClient(),
    supportChat: options.supportChat ?? new DisabledSupportChatClient(),
    serviceName: options.serviceName ?? "courselit-api",
    databaseReady: true,
    logger: options.logger ?? observability.logger,
    observability,
    paymentProvider: options.paymentProvider,
    sendLit: sendLitConfig(),
    storefrontCache: options.storefrontCache,
    auth,
    authServer,
    async close() {
      await new Promise<void>((resolve) => {
        if (!authServer) {
          resolve();
          return;
        }
        authServer.close(() => resolve());
      });
      globalThis.fetch = originalFetch;
      await client.close();
    },
  };
}

/**
 * A self-hosted installation (`BILLING_MODE=oss`) runs one school, which only
 * the `SUPER_ADMIN_EMAIL` account can create, so the API won't start without it.
 */
export function assertSelfHostedConfig(env: NodeJS.ProcessEnv): void {
  if (env.BILLING_MODE === "oss" && !superAdminEmail(env.SUPER_ADMIN_EMAIL)) {
    throw new Error(
      "SUPER_ADMIN_EMAIL is required when BILLING_MODE=oss: set it to the email of the account that creates this installation's school.",
    );
  }
}

/** Production runtime; migrations are applied by the application deployment. */
export async function createPostgresRuntime(options: {
  databaseUrl: string;
  clock?: Clock;
  apiKeyPepper: string;
  serviceName?: string;
  publicApiUrl: string;
  webOrigin?: string;
  logger?: Logger;
  observability?: Observability;
  authSecret: string;
  mediaLit?: MediaLitClient;
  unsplash?: UnsplashClient;
  gifs?: GifClient;
  supportChat?: SupportChatClient;
  paymentProvider?: PaymentProvider;
  storefrontCache?: StorefrontCache;
}): Promise<Runtime> {
  assertSelfHostedConfig(process.env);
  const client = new Pool({ connectionString: options.databaseUrl });
  await client.query("select 1");
  const requiredTables = [
    "school_accounts",
    "school_sessions",
    "school_auth_tickets",
    "memberships",
    "learner_memberships",
  ];
  const tables = await client.query<{ tablename: string }>(
    `select tablename
       from pg_tables
      where schemaname = 'public'
        and tablename = any($1::text[])`,
    [requiredTables],
  );
  const foundTables = new Set(tables.rows.map((row) => row.tablename));
  const missingTables = requiredTables.filter((table) => !foundTables.has(table));
  if (missingTables.length > 0) {
    await client.end();
    throw new Error(`schema_missing:${missingTables.join(",")}`);
  }
  const db = drizzlePostgres(client, {
    schema: { ...schema, ...billingSchema },
  }) as unknown as AppDb;
  const clock = options.clock ?? systemClock;
  const billingMode = process.env.BILLING_MODE === "oss" ? "oss" : ("cloud" as const);
  // Plan limits are the deployment's; on courselit.app a missing one fails here.
  if (billingMode === "cloud") configurePlanLimits(readPlanLimits(process.env));
  const billing = await composeBilling(db, clock, {
    mode: billingMode,
    webOrigin: options.webOrigin,
  });
  if (billingMode === "cloud") {
    await rebindFakeProviderMemory(db, billing.fake);
  }
  const auth = createAdminAuth({
    db,
    publicApiUrl: options.publicApiUrl,
    webOrigin: options.webOrigin,
    secret: options.authSecret,
  });
  const observability =
    options.observability ??
    createObservability({
      serviceName: options.serviceName ?? "courselit-api",
      environment: "production",
      contextPolicy: {
        propertyAllowlist: TELEMETRY_PROPERTY_ALLOWLIST,
        identifierKeys: TELEMETRY_IDENTIFIER_KEYS,
      },
    });
  return {
    client,
    db,
    clock,
    apiKeyPepper: options.apiKeyPepper,
    billing,
    billingMode,
    mediaLit: options.mediaLit ?? createMediaLitClientFromEnv(),
    unsplash: options.unsplash ?? createUnsplashClientFromEnv(),
    gifs: options.gifs ?? createGifClientFromEnv(),
    supportChat: options.supportChat ?? createSupportChatClientFromEnv(billingMode),
    serviceName: options.serviceName ?? "courselit-api",
    databaseReady: true,
    logger: options.logger ?? observability.logger,
    observability,
    paymentProvider: options.paymentProvider,
    sendLit: sendLitConfig(),
    storefrontCache:
      options.storefrontCache ??
      createStorefrontCacheFromEnv(process.env, (error, schoolId) =>
        (options.logger ?? observability.logger).warn(
          { event: "storefront.revalidate_failed", schoolId, error: String(error) },
          "Failed to clear the storefront cache",
        ),
      ),
    auth,
    authServer: null,
    async close() {
      await client.end();
    },
  };
}

export function freezeRuntimeClock(at: Date): Clock {
  return frozenClock(at);
}

export type { BillingBundle };
