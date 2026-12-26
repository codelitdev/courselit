import { createPlatformError, type PlatformError } from "@codelitdev/platform";
import { resolveSchoolByHost } from "./schools.js";
import type { AppDb } from "./types.js";

type Result = { ok: true; value: string } | { ok: false; error: PlatformError };

function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1"
  );
}

/**
 * Where a learner goes after paying: an address on a site of the school they
 * buy from, either its platform subdomain or a verified custom domain. The
 * payment provider sends the learner there, so any other host is refused.
 * Outside production, loopback hosts work without naming a school, because the
 * local storefront also runs at `localhost:<port>/…?school=<id>`.
 */
export async function checkoutReturnUrl(
  db: AppDb,
  schoolId: string,
  requested: string | undefined,
  fallback: string,
): Promise<Result> {
  if (requested === undefined) return { ok: true, value: fallback };
  const refused: Result = {
    ok: false,
    error: createPlatformError("validation_failed", {
      safeDetails: { reason: "invalid_return_url" },
    }),
  };
  let url: URL;
  try {
    url = new URL(requested);
  } catch {
    return refused;
  }
  if (url.username || url.password) return refused;
  const loopback = isLoopback(url.hostname);
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
    return refused;
  if (loopback && process.env.NODE_ENV !== "production") {
    return { ok: true, value: url.toString() };
  }
  const school = await resolveSchoolByHost(db, url.host);
  return school?.id === schoolId ? { ok: true, value: url.toString() } : refused;
}
