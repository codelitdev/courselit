import type { createCimdClientDiscovery } from "@better-auth/cimd";
import { APIError, getIP } from "better-auth/api";

type ClientDiscovery = ReturnType<typeof createCimdClientDiscovery>;

const MINUTE_MS = 60 * 1000;

/**
 * How many metadata documents of clients CourseLit hasn't stored yet may be
 * read per minute, and at the same time. All of them stay below the plugin's
 * own budget (120 a minute and 30 per origin, 16 at once and 4 per origin),
 * so there is always room to refresh a client that people already use.
 */
export const NEW_CLIENT_METADATA_LIMITS = {
  perAddress: 10,
  perOrigin: 20,
  total: 80,
  activePerOrigin: 3,
  active: 12,
} as const;

const tooMany = () =>
  new APIError("TOO_MANY_REQUESTS", {
    error: "temporarily_unavailable",
    error_description: "Too many new clients right now. Try again in a minute.",
  });

/** Applies {@link NEW_CLIENT_METADATA_LIMITS} in front of `discovery`. Clients
 * that are already stored pass straight through. */
export function limitNewClientDiscovery(
  discovery: ClientDiscovery,
  now: () => number = Date.now,
): ClientDiscovery {
  let started: Array<{ at: number; address: string; origin: string }> = [];
  const active: string[] = [];
  return {
    ...discovery,
    async resolve(ctx, clientId, existing) {
      if (existing) return discovery.resolve(ctx, clientId, existing);
      const headers = ctx.headers ?? ctx.request?.headers;
      const address = (headers && getIP(headers, ctx.context.options)) || "unknown";
      const origin = new URL(clientId).origin;
      const at = now();
      // Refused requests aren't added, so this never outgrows `total`.
      started = started.filter((entry) => entry.at > at - MINUTE_MS);
      const limits = NEW_CLIENT_METADATA_LIMITS;
      if (
        started.length >= limits.total ||
        active.length >= limits.active ||
        started.filter((entry) => entry.address === address).length >= limits.perAddress ||
        started.filter((entry) => entry.origin === origin).length >= limits.perOrigin ||
        active.filter((entry) => entry === origin).length >= limits.activePerOrigin
      ) {
        throw tooMany();
      }
      started.push({ at, address, origin });
      active.push(origin);
      try {
        return await discovery.resolve(ctx, clientId, existing);
      } finally {
        active.splice(active.indexOf(origin), 1);
      }
    },
  };
}
