import { type Clock, type PlatformError, uuidv7 } from "@codelitdev/platform";
import { createHash } from "node:crypto";
import { and, asc, count, eq, gte, isNull, ne, or, type SQL } from "drizzle-orm";
import { rateLimitedError, windowRetryAfterSeconds } from "./rate-limit-retry.js";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * Mail anyone can trigger at an arbitrary address, which goes out under
 * CourseLit's reputation (docs/wip/plan-limits.md, S14 and S28).
 */
export type TriggeredMailKind = "sign_in_code" | "lead_magnet";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type Window = { limit: number; windowMs: number };

/** The limits, from the plan's rate-limit table. */
export const TRIGGERED_MAIL_LIMITS: Record<
  TriggeredMailKind,
  { addressPerSchool: Window; school: Window; ip: Window; addressPlatform: Window }
> = {
  sign_in_code: {
    addressPerSchool: { limit: 5, windowMs: HOUR },
    school: { limit: 50, windowMs: HOUR },
    ip: { limit: 20, windowMs: HOUR },
    addressPlatform: { limit: 10, windowMs: HOUR },
  },
  lead_magnet: {
    addressPerSchool: { limit: 3, windowMs: DAY },
    school: { limit: 100, windowMs: DAY },
    ip: { limit: 20, windowMs: HOUR },
    addressPlatform: { limit: 10, windowMs: DAY },
  },
};

const SCOPE = "triggered_mail";
/** How a counted sign-in code was asked for, when it was for a known learner. */
const KNOWN_LEARNER = "known_learner";
const KNOWN_ADDRESS = "known_address";

/** One learner's address signing in from one network address, remembered so
 * other people's requests can't use up that learner's sign-in codes. Aged out
 * by data-retention.ts. */
export const SIGN_IN_ADDRESS_SCOPE = "sign_in_address";

function signInAddressDigest(email: string, clientIp: string): string {
  return createHash("sha256").update(`${email}:${clientIp}`).digest("hex");
}

/** Remembers that `email` signed in to the school from `clientIp`. */
export async function rememberSignInAddress(
  db: AppDb,
  input: { schoolId: string; email: string; clientIp: string | null },
  clock: Clock,
): Promise<void> {
  if (!input.clientIp) return;
  const email = input.email.trim().toLowerCase();
  const where = and(
    eq(schema.rateLimitEvents.schoolId, input.schoolId),
    eq(schema.rateLimitEvents.scope, SIGN_IN_ADDRESS_SCOPE),
    eq(schema.rateLimitEvents.subjectId, email),
    eq(schema.rateLimitEvents.fingerprint, signInAddressDigest(email, input.clientIp)),
  );
  await db.delete(schema.rateLimitEvents).where(where);
  await db.insert(schema.rateLimitEvents).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    userId: "learner",
    scope: SIGN_IN_ADDRESS_SCOPE,
    action: "email",
    subjectId: email,
    fingerprint: signInAddressDigest(email, input.clientIp),
    createdAt: clock.now(),
  });
}

/** Whether the school already has an account for this address, and whether
 * that learner signed in from `clientIp` before. */
async function knownLearner(
  db: AppDb,
  input: { schoolId: string; email: string; clientIp: string | null },
): Promise<{ account: boolean; address: boolean }> {
  const [account] = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, input.schoolId),
        eq(schema.schoolAccounts.email, input.email),
      ),
    )
    .limit(1);
  if (!account || !input.clientIp) return { account: Boolean(account), address: false };
  const [address] = await db
    .select({ id: schema.rateLimitEvents.id })
    .from(schema.rateLimitEvents)
    .where(
      and(
        eq(schema.rateLimitEvents.schoolId, input.schoolId),
        eq(schema.rateLimitEvents.scope, SIGN_IN_ADDRESS_SCOPE),
        eq(schema.rateLimitEvents.subjectId, input.email),
        eq(
          schema.rateLimitEvents.fingerprint,
          signInAddressDigest(input.email, input.clientIp),
        ),
      ),
    )
    .limit(1);
  return { account: true, address: Boolean(address) };
}

/** When sign-in codes were sent to `email` for this school at the request of
 * one network address since `since`, oldest first. */
export async function signInCodesSent(
  db: AppDb,
  input: { schoolId: string; email: string; clientIp: string | null; since: Date },
): Promise<Date[]> {
  const rows = await db
    .select({ createdAt: schema.rateLimitEvents.createdAt })
    .from(schema.rateLimitEvents)
    .where(
      and(
        eq(schema.rateLimitEvents.schoolId, input.schoolId),
        eq(schema.rateLimitEvents.scope, SCOPE),
        eq(schema.rateLimitEvents.action, "sign_in_code"),
        eq(schema.rateLimitEvents.subjectId, input.email.trim().toLowerCase()),
        eq(schema.rateLimitEvents.userId, input.clientIp ?? "unknown"),
        gte(schema.rateLimitEvents.createdAt, input.since),
      ),
    )
    .orderBy(asc(schema.rateLimitEvents.createdAt));
  return rows.map((row) => new Date(row.createdAt));
}

async function recent(db: AppDb, where: SQL | undefined): Promise<number> {
  const [row] = await db.select({ count: count() }).from(schema.rateLimitEvents).where(where);
  return Number(row?.count ?? 0);
}

/**
 * Checks every limit for one more email of `kind` to `email` and, when all
 * pass, records it. The address and IP limits count across every school, so
 * one address can't be flooded from many schools.
 *
 * Sign-in codes are what learners get in with, so other people's requests must
 * not use up a learner's:
 * - the per-address limit counts each requesting network address on its own;
 * - codes for a school's existing learners don't count towards, and aren't
 *   refused by, the school limit;
 * - a learner asking from where they signed in before skips the limit that
 *   adds up everyone's requests for the address.
 */
export async function assertTriggeredMailAllowed(
  db: AppDb,
  input: { schoolId: string; kind: TriggeredMailKind; email: string; clientIp: string | null },
  clock: Clock,
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  const limits = TRIGGERED_MAIL_LIMITS[input.kind];
  const now = clock.now().getTime();
  const since = (window: Window) => new Date(now - window.windowMs);
  const base = (window: Window) =>
    and(
      eq(schema.rateLimitEvents.scope, SCOPE),
      eq(schema.rateLimitEvents.action, input.kind),
      gte(schema.rateLimitEvents.createdAt, since(window)),
    );
  const email = input.email.trim().toLowerCase();
  const signIn = input.kind === "sign_in_code";
  const known = signIn
    ? await knownLearner(db, { ...input, email })
    : { account: false, address: false };
  const checks: Array<[Window, SQL | undefined]> = [
    [
      limits.addressPerSchool,
      and(
        base(limits.addressPerSchool),
        eq(schema.rateLimitEvents.schoolId, input.schoolId),
        eq(schema.rateLimitEvents.subjectId, email),
        signIn ? eq(schema.rateLimitEvents.userId, input.clientIp ?? "unknown") : undefined,
      ),
    ],
  ];
  if (!known.account) {
    checks.push([
      limits.school,
      and(
        base(limits.school),
        eq(schema.rateLimitEvents.schoolId, input.schoolId),
        isNull(schema.rateLimitEvents.fingerprint),
      ),
    ]);
  }
  if (!known.address) {
    checks.push([
      limits.addressPlatform,
      and(
        base(limits.addressPlatform),
        eq(schema.rateLimitEvents.subjectId, email),
        or(
          isNull(schema.rateLimitEvents.fingerprint),
          ne(schema.rateLimitEvents.fingerprint, KNOWN_ADDRESS),
        ),
      ),
    ]);
  }
  if (input.clientIp) {
    checks.push([limits.ip, and(base(limits.ip), eq(schema.rateLimitEvents.userId, input.clientIp))]);
  }
  for (const [window, where] of checks) {
    const sent = await recent(db, where);
    if (sent >= window.limit) {
      // The event whose leaving the window makes room for one more.
      const [leaving] = await db
        .select({ createdAt: schema.rateLimitEvents.createdAt })
        .from(schema.rateLimitEvents)
        .where(where)
        .orderBy(asc(schema.rateLimitEvents.createdAt))
        .offset(sent - window.limit)
        .limit(1);
      return {
        ok: false,
        error: rateLimitedError(
          `${input.kind}_limit`,
          leaving
            ? windowRetryAfterSeconds([new Date(leaving.createdAt)], 1, window.windowMs, clock.now())
            : window.windowMs / 1000,
        ),
      };
    }
  }
  await db.insert(schema.rateLimitEvents).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    userId: input.clientIp ?? "unknown",
    scope: SCOPE,
    action: input.kind,
    subjectId: email,
    fingerprint: known.address ? KNOWN_ADDRESS : known.account ? KNOWN_LEARNER : null,
    createdAt: clock.now(),
  });
  return { ok: true };
}
