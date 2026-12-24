import { randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { and, asc, eq, gt } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { windowRetryAfterSeconds } from "../rate-limit-retry.js";
import type { AppDb } from "../types.js";

/** Better Auth endpoints that email a code to the address in the body. */
const SEND_ENDPOINTS: readonly string[] = [
  "/email-otp/send-verification-otp",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/send-verification-email",
];
/** Better Auth endpoints that check a code for the address in the body. */
const VERIFY_ENDPOINTS: readonly string[] = [
  "/sign-in/email-otp",
  "/email-otp/verify-email",
  "/email-otp/check-verification-otp",
  "/email-otp/reset-password",
];

const HOUR = 60 * 60 * 1000;

/**
 * Limits per staff email address. `shared` counts every request for the
 * address together. `own` counts the ones from a single network address where
 * the account is signed in, which are left out of `shared`: other people's
 * requests can then never use up what the account's owner needs.
 */
export const STAFF_CODE_LIMITS = {
  send: { shared: 20, own: 10, windowMs: HOUR },
  verify: { shared: 50, own: 50, windowMs: 24 * HOUR },
} as const;

export function staffCodeAction(path: string): keyof typeof STAFF_CODE_LIMITS | null {
  if (SEND_ENDPOINTS.includes(path)) return "send";
  return VERIFY_ENDPOINTS.includes(path) ? "verify" : null;
}

async function signedInFrom(db: AppDb, email: string, address: string): Promise<boolean> {
  const [session] = await db
    .select({ id: schema.session.id })
    .from(schema.session)
    .innerJoin(schema.user, eq(schema.user.id, schema.session.userId))
    .where(and(eq(schema.user.email, email), eq(schema.session.ipAddress, address)))
    .limit(1);
  return Boolean(session);
}

/**
 * Counts one more code sent to, or tried for, `email`, and refuses it with a
 * 429 once the limit is reached. The counters are `verification` rows, which
 * Better Auth removes after they expire.
 */
export async function assertStaffCodeAllowed(
  db: AppDb,
  input: { action: keyof typeof STAFF_CODE_LIMITS; email: string; address: string | null },
  now: Date = new Date(),
): Promise<void> {
  const email = input.email.trim().toLowerCase();
  const limits = STAFF_CODE_LIMITS[input.action];
  const own = input.address !== null && (await signedInFrom(db, email, input.address));
  const limit = own ? limits.own : limits.shared;
  const identifier = `staff-code-${input.action}:${own ? `${input.address}:` : ""}${email}`;
  const id = randomUUID();
  // Added before counting, so requests sent at the same time all see each other.
  await db.insert(schema.verification).values({
    id,
    identifier,
    value: "1",
    expiresAt: new Date(now.getTime() + limits.windowMs),
    createdAt: now,
    updatedAt: now,
  });
  const counted = await db
    .select({ id: schema.verification.id, createdAt: schema.verification.createdAt })
    .from(schema.verification)
    .where(
      and(eq(schema.verification.identifier, identifier), gt(schema.verification.expiresAt, now)),
    )
    .orderBy(asc(schema.verification.createdAt));
  if (counted.length <= limit) return;
  await db.delete(schema.verification).where(eq(schema.verification.id, id));
  const retryAfterSeconds = windowRetryAfterSeconds(
    counted.filter((row) => row.id !== id).map((row) => new Date(row.createdAt)),
    limit,
    limits.windowMs,
    now,
  );
  throw new APIError(
    "TOO_MANY_REQUESTS",
    {
      code: "TOO_MANY_ATTEMPTS",
      message: "Too many attempts for this email address. Try again later.",
      details: { retryAfterSeconds },
    },
    { "Retry-After": String(retryAfterSeconds) },
  );
}
