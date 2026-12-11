import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import { and, eq, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  effectiveEmailEnabled,
  LEARNER_NOTIFICATION_TYPES,
} from "./notification-email-policy.js";
import type { AppDb } from "./types.js";

/**
 * One-click unsubscribe from learner notification email (RFC 8058).
 *
 * Every learner notification email and digest carries a link, and the
 * `List-Unsubscribe` header, with a token naming the learner and what the
 * email was about: one notification type, or `all` community email (the
 * digest's). The token is an HMAC, so it needs no storage and never expires;
 * it only ever turns email off for that learner (and back on, to undo), which
 * anyone holding the email could do from it anyway.
 */

/** What a token unsubscribes from: one learner notification type, or all. */
export type UnsubscribeScope = (typeof LEARNER_NOTIFICATION_TYPES)[number] | "all";

const TOKEN_VERSION = "u1";

function isScope(value: string): value is UnsubscribeScope {
  return (
    value === "all" || (LEARNER_NOTIFICATION_TYPES as readonly string[]).includes(value)
  );
}

/** The signing key, derived from the deployment's auth secret so that it is
 * never the secret itself. Null when there is no secret: no links then. */
function signingKey(secret: string | undefined): Buffer | null {
  const value = secret?.trim();
  if (!value) return null;
  return createHash("sha256")
    .update(`courselit:notification-unsubscribe:${value}`)
    .digest();
}

function signature(
  key: Buffer,
  schoolId: string,
  accountId: string,
  scope: string,
): Buffer {
  return createHmac("sha256", key)
    .update(`${TOKEN_VERSION}:${schoolId}:${accountId}:${scope}`, "utf8")
    .digest()
    .subarray(0, 16);
}

function uuidToBase64Url(id: string): string | null {
  const hex = id.replace(/-/g, "");
  return /^[0-9a-f]{32}$/i.test(hex)
    ? Buffer.from(hex, "hex").toString("base64url")
    : null;
}

function base64UrlToUuid(value: string): string | null {
  if (!/^[A-Za-z0-9_-]{22}$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  // Only the canonical encoding names the account.
  if (bytes.length !== 16 || bytes.toString("base64url") !== value) return null;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A token for the learner's school account; null without a secret. */
export function signUnsubscribeToken(
  input: { schoolId: string; schoolAccountId: string; scope: UnsubscribeScope },
  secret: string | undefined = process.env.AUTH_SECRET,
): string | null {
  const key = signingKey(secret);
  const account = uuidToBase64Url(input.schoolAccountId);
  if (!key || !account) return null;
  const sig = signature(key, input.schoolId, input.schoolAccountId, input.scope);
  return `${TOKEN_VERSION}.${account}.${input.scope}.${sig.toString("base64url")}`;
}

/** The token's learner and scope, if it was signed for this school. */
export function verifyUnsubscribeToken(
  token: string,
  schoolId: string,
  secret: string | undefined = process.env.AUTH_SECRET,
): { schoolAccountId: string; scope: UnsubscribeScope } | null {
  const key = signingKey(secret);
  if (!key || token.length > 200) return null;
  const [version, account, scope, sig, ...rest] = token.split(".");
  if (version !== TOKEN_VERSION || !account || !scope || !sig || rest.length > 0)
    return null;
  if (!isScope(scope)) return null;
  const schoolAccountId = base64UrlToUuid(account);
  if (!schoolAccountId) return null;
  // Compared as text, so a non-canonical encoding of the same bytes fails.
  const expected = Buffer.from(
    signature(key, schoolId, schoolAccountId, scope).toString("base64url"),
  );
  const actual = Buffer.from(sig);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return null;
  return { schoolAccountId, scope };
}

/** The school site path an unsubscribe link opens. A POST to it (a mailbox
 * provider's one-click unsubscribe) is forwarded to the API by the site. */
export function unsubscribePath(token: string): string {
  return `/unsubscribe/${encodeURIComponent(token)}`;
}

/**
 * The unsubscribe link and headers for one learner email, or null when links
 * can't be signed. `origin` is the school site's.
 */
export function learnerUnsubscribe(
  origin: string,
  input: { schoolId: string; schoolAccountId: string; scope: UnsubscribeScope },
): { url: string; headers: Record<string, string> } | null {
  const token = signUnsubscribeToken(input);
  if (!token) return null;
  const url = `${origin}${unsubscribePath(token)}`;
  return {
    url,
    headers: {
      "List-Unsubscribe": `<${url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type UnsubscribeResult = {
  status: "unsubscribed";
  schoolName: string;
  scope: "type" | "all";
  type: UnsubscribeScope | null;
  /** The types whose email this turned off, for an undo. */
  changedTypes: string[];
};

async function resolveToken(
  db: AppDb,
  schoolId: string,
  token: string,
): Promise<
  Result<{ schoolAccountId: string; scope: UnsubscribeScope; schoolName: string }>
> {
  const verified = verifyUnsubscribeToken(token, schoolId);
  if (!verified) return { ok: false, error: createPlatformError("validation_failed") };
  const [row] = await db
    .select({ status: schema.schoolAccounts.status, schoolName: schema.schools.name })
    .from(schema.schoolAccounts)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolAccounts.schoolId))
    .where(
      and(
        eq(schema.schoolAccounts.id, verified.schoolAccountId),
        eq(schema.schoolAccounts.schoolId, schoolId),
      ),
    )
    .limit(1);
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  return { ok: true, value: { ...verified, schoolName: row.schoolName } };
}

/** Sets email on or off for some of a learner's notification types, keeping
 * each type's app channel as it is. */
async function setEmail(
  db: AppDb,
  target: { schoolId: string; schoolAccountId: string },
  types: readonly string[],
  emailEnabled: boolean,
  clock: Clock,
): Promise<void> {
  if (types.length === 0) return;
  const now = clock.now();
  const table = schema.learnerNotificationPreferences;
  await db
    .insert(table)
    .values(
      types.map((type) => ({
        id: uuidv7(clock),
        schoolId: target.schoolId,
        schoolAccountId: target.schoolAccountId,
        type,
        appEnabled: true,
        emailEnabled,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [table.schoolId, table.schoolAccountId, table.type],
      set: { emailEnabled, updatedAt: now },
    });
}

async function emailOnTypes(
  db: AppDb,
  target: { schoolId: string; schoolAccountId: string },
  types: readonly string[],
): Promise<string[]> {
  const rows = await db
    .select({
      type: schema.learnerNotificationPreferences.type,
      emailEnabled: schema.learnerNotificationPreferences.emailEnabled,
    })
    .from(schema.learnerNotificationPreferences)
    .where(
      and(
        eq(schema.learnerNotificationPreferences.schoolId, target.schoolId),
        eq(
          schema.learnerNotificationPreferences.schoolAccountId,
          target.schoolAccountId,
        ),
        inArray(schema.learnerNotificationPreferences.type, [...types]),
      ),
    );
  const explicit = new Map(rows.map((row) => [row.type, row.emailEnabled]));
  return types.filter((type) =>
    effectiveEmailEnabled("learner", type, explicit.get(type)),
  );
}

/** The one-click unsubscribe: email off for the token's type, or for every
 * learner notification type. Unsubscribing twice changes nothing. */
export async function unsubscribeNotificationEmails(
  db: AppDb,
  schoolId: string,
  token: string,
  clock: Clock,
): Promise<Result<UnsubscribeResult>> {
  const resolved = await resolveToken(db, schoolId, token);
  if (!resolved.ok) return resolved;
  const { schoolAccountId, scope, schoolName } = resolved.value;
  const target = { schoolId, schoolAccountId };
  const types: string[] = scope === "all" ? [...LEARNER_NOTIFICATION_TYPES] : [scope];
  const changedTypes = await emailOnTypes(db, target, types);
  await setEmail(db, target, types, false, clock);
  return {
    ok: true,
    value: {
      status: "unsubscribed",
      schoolName,
      scope: scope === "all" ? "all" : "type",
      type: scope === "all" ? null : scope,
      changedTypes,
    },
  };
}

/** Undoes an unsubscribe: email back on for the token's type, or, for an
 * `all` token, for the `types` it turned off (all of them when not given). */
export async function resubscribeNotificationEmails(
  db: AppDb,
  schoolId: string,
  token: string,
  types: readonly string[] | undefined,
  clock: Clock,
): Promise<Result<{ status: "resubscribed"; types: string[] }>> {
  const resolved = await resolveToken(db, schoolId, token);
  if (!resolved.ok) return resolved;
  const { schoolAccountId, scope } = resolved.value;
  const allowed: readonly string[] =
    scope === "all" ? LEARNER_NOTIFICATION_TYPES : [scope];
  const chosen =
    scope === "all" && types
      ? allowed.filter((type) => types.includes(type))
      : [...allowed];
  await setEmail(db, { schoolId, schoolAccountId }, chosen, true, clock);
  return { ok: true, value: { status: "resubscribed", types: chosen } };
}
