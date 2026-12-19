import { timingSafeEqual } from "node:crypto";
import { schoolCacheTag } from "./school-cache-tag";
import { isValidSchoolId } from "./school-resolution";

type RevalidateDeps = {
  /** `STOREFRONT_REVALIDATE_SECRET`; the route is off without it. */
  secret: string | undefined;
  /** Drops the school's cached public API data. */
  revalidate(tag: string): void;
  /** Forgets the school's cached host lookups and in-flight reads. */
  forgetSchool(schoolId: string): void;
};

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * `POST /api/internal/revalidate` with `{ schoolId }`, called by the API after
 * staff change a school, so its site shows the change on the next request.
 * Only the API knows the shared secret; without one configured the route
 * doesn't exist.
 */
export async function handleRevalidateRequest(
  request: Request,
  deps: RevalidateDeps,
): Promise<Response> {
  const secret = deps.secret?.trim();
  if (!secret) return new Response("Not Found", { status: 404 });
  const auth = request.headers.get("authorization") ?? "";
  const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  if (!given || !sameSecret(given, secret)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as {
    schoolId?: unknown;
  } | null;
  const schoolId = body?.schoolId;
  if (typeof schoolId !== "string" || !isValidSchoolId(schoolId)) {
    return new Response("Bad Request", { status: 400 });
  }
  deps.revalidate(schoolCacheTag(schoolId));
  deps.forgetSchool(schoolId);
  return new Response(null, { status: 204 });
}
