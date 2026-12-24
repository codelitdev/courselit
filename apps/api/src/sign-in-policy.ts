import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { emailDomainOf } from "./sso-email.js";
import type { AppDb } from "./types.js";

export type SignInMethod = "email" | "google" | "sso";
/** `sso_unavailable`: the address has to use SSO, which is waiting to be turned
 * on again after a settings change, so there is no way in right now. */
export type SignInPolicyDenial =
  | "sso_required"
  | "sso_unavailable"
  | "sign_in_method_disabled";
export type SignInPolicyResult =
  | { allowed: true }
  | { allowed: false; reason: SignInPolicyDenial };

/** Whether the platform has Google keys at all. */
export function platformGoogleAvailable(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

type SchoolForPolicy = Pick<typeof schema.schools.$inferSelect, "id" | "loginMethods">;

/** The school's active SSO connection, if any. */
export async function activeSsoConnection(db: AppDb, schoolId: string) {
  const [connection] = await db
    .select()
    .from(schema.schoolSsoConnections)
    .where(
      and(
        eq(schema.schoolSsoConnections.schoolId, schoolId),
        eq(schema.schoolSsoConnections.status, "active"),
      ),
    )
    .limit(1);
  return connection ?? null;
}

/**
 * A connection that required SSO until its settings changed and that waits to
 * be tested and turned on again. Its requirement stays in force meanwhile.
 */
async function heldSsoConnections(db: AppDb, schoolId: string) {
  return db
    .select({ id: schema.schoolSsoConnections.id })
    .from(schema.schoolSsoConnections)
    .where(
      and(
        eq(schema.schoolSsoConnections.schoolId, schoolId),
        eq(schema.schoolSsoConnections.status, "draft"),
        eq(schema.schoolSsoConnections.enforcement, "required_for_domains"),
        eq(schema.schoolSsoConnections.enforcementHeld, true),
      ),
    );
}

/** Whether an email is the school owner's own account. */
async function isSchoolOwnerEmail(
  db: AppDb,
  schoolId: string,
  email: string,
): Promise<boolean> {
  const [owner] = await db
    .select({ email: schema.schoolAccounts.email })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(
      and(eq(schema.memberships.schoolId, schoolId), eq(schema.memberships.isOwner, true)),
    )
    .limit(1);
  return owner?.email.trim().toLowerCase() === email.trim().toLowerCase();
}

/**
 * Whether "SSO required" may still be enforced, from the last plan billing
 * confirmed (`schools.last_plan`) and any running trial. Enforcement stops only
 * after a confirmed lapse: with no known plan, or while billing can't be read,
 * it keeps enforcing, so an outage never lets an offboarded employee in with
 * an email code (S10). `schoolPlan` refreshes `last_plan` on every billing
 * change, at a trial's end and hourly.
 */
export async function ssoEnforcementApplies(
  db: AppDb,
  schoolId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [school] = await db
    .select({ lastPlan: schema.schools.lastPlan })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const plan = school?.lastPlan as { kind?: string; plan?: string; endsAt?: string } | null;
  if (!plan?.kind || plan.kind === "unknown" || plan.kind === "oss") return true;
  if (plan.kind === "paid") return plan.plan === "business";
  if (plan.kind === "trial") return !plan.endsAt || new Date(plan.endsAt) > now;
  return false;
}

/** Whether an email's domain is a verified domain of this connection. */
export async function isVerifiedSsoDomainEmail(
  db: AppDb,
  connectionId: string,
  email: string,
): Promise<boolean> {
  const domain = emailDomainOf(email);
  if (!domain) return false;
  const [row] = await db
    .select({ id: schema.schoolSsoDomains.id })
    .from(schema.schoolSsoDomains)
    .where(
      and(
        eq(schema.schoolSsoDomains.connectionId, connectionId),
        eq(schema.schoolSsoDomains.domain, domain),
        isNotNull(schema.schoolSsoDomains.verifiedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Whether a school may sign someone in, or keep them signed in, with a
 * method. This is the one policy check; the start endpoints call it early and
 * `issueSchoolSession` calls it again, so no path is missed.
 *
 * - A method is on when the school turned it on (`login_methods`), or, for
 *   SSO, exactly when it has an active connection.
 * - If every method the school has on is unusable (Google without platform
 *   keys, SSO not active), email codes are allowed so no learner is locked
 *   out by something the school didn't choose.
 * - When the active connection requires SSO for its verified domains, an
 *   address in one of them can only sign in with SSO. Pass `email` whenever
 *   it is known; Google's start endpoint can't know it yet.
 * - That requirement survives a settings change that sends the connection back
 *   to draft. Only the school's owner can use another method until then.
 */
export async function sessionMethodAllowed(
  db: AppDb,
  input: {
    school: SchoolForPolicy;
    email?: string | null;
    method: SignInMethod;
    /** For `sso`: the connection the session belongs to. */
    ssoConnectionId?: string | null;
  },
): Promise<SignInPolicyResult> {
  const connection = await activeSsoConnection(db, input.school.id);
  if (input.method === "sso") {
    const ok =
      Boolean(connection) &&
      (!input.ssoConnectionId || connection!.id === input.ssoConnectionId);
    return ok ? { allowed: true } : { allowed: false, reason: "sign_in_method_disabled" };
  }
  if (
    connection &&
    connection.enforcement === "required_for_domains" &&
    input.email &&
    (await ssoEnforcementApplies(db, input.school.id)) &&
    (await isVerifiedSsoDomainEmail(db, connection.id, input.email))
  ) {
    return { allowed: false, reason: "sso_required" };
  }
  if (!connection && input.email) {
    for (const held of await heldSsoConnections(db, input.school.id)) {
      if (
        (await isVerifiedSsoDomainEmail(db, held.id, input.email)) &&
        (await ssoEnforcementApplies(db, input.school.id)) &&
        !(await isSchoolOwnerEmail(db, input.school.id, input.email))
      ) {
        return { allowed: false, reason: "sso_unavailable" };
      }
    }
  }
  const usable = new Set<SignInMethod>();
  for (const method of input.school.loginMethods) {
    if (method === "email") usable.add("email");
    if (method === "google" && platformGoogleAvailable()) usable.add("google");
  }
  if (connection) usable.add("sso");
  if (usable.size === 0) usable.add("email");
  return usable.has(input.method)
    ? { allowed: true }
    : { allowed: false, reason: "sign_in_method_disabled" };
}

/**
 * The methods a school's learners can use right now, as the storefront shows
 * them: what the policy would allow for an address with no enforcement.
 */
export async function usableSignInMethods(
  db: AppDb,
  school: SchoolForPolicy,
): Promise<SignInMethod[]> {
  const methods: SignInMethod[] = [];
  for (const method of ["email", "google", "sso"] as const) {
    const result = await sessionMethodAllowed(db, { school, method });
    if (result.allowed) methods.push(method);
  }
  return methods;
}

/** End every session a school's learners hold that was created with a method. */
export async function endSessionsForMethod(
  db: AppDb,
  schoolId: string,
  method: SignInMethod,
): Promise<number> {
  const deleted = await db
    .delete(schema.schoolSessions)
    .where(
      and(
        eq(schema.schoolSessions.schoolId, schoolId),
        eq(schema.schoolSessions.authenticationMethod, method),
      ),
    )
    .returning({ id: schema.schoolSessions.id });
  return deleted.length;
}

/**
 * Turning enforcement on: end the non-SSO sessions of accounts whose email is
 * in one of the connection's verified domains. Otherwise people removed from
 * the IdP would keep their access until their sessions expire.
 */
export async function endNonSsoSessionsForEnforcedDomains(
  db: AppDb,
  connectionId: string,
): Promise<number> {
  const [connection] = await db
    .select({ schoolId: schema.schoolSsoConnections.schoolId })
    .from(schema.schoolSsoConnections)
    .where(eq(schema.schoolSsoConnections.id, connectionId))
    .limit(1);
  if (!connection) return 0;
  const domainRows = await db
    .select({ domain: schema.schoolSsoDomains.domain })
    .from(schema.schoolSsoDomains)
    .where(
      and(
        eq(schema.schoolSsoDomains.connectionId, connectionId),
        isNotNull(schema.schoolSsoDomains.verifiedAt),
      ),
    );
  const domains = new Set(domainRows.map((row) => row.domain));
  if (domains.size === 0) return 0;
  const sessions = await db
    .select({
      id: schema.schoolSessions.id,
      email: schema.schoolAccounts.email,
    })
    .from(schema.schoolSessions)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.schoolSessions.schoolAccountId),
    )
    .where(
      and(
        eq(schema.schoolSessions.schoolId, connection.schoolId),
        ne(schema.schoolSessions.authenticationMethod, "sso"),
      ),
    );
  const ids = sessions
    .filter((row) => {
      const domain = emailDomainOf(row.email);
      return domain !== null && domains.has(domain);
    })
    .map((row) => row.id);
  if (ids.length === 0) return 0;
  const deleted = await db
    .delete(schema.schoolSessions)
    .where(inArray(schema.schoolSessions.id, ids))
    .returning({ id: schema.schoolSessions.id });
  return deleted.length;
}
