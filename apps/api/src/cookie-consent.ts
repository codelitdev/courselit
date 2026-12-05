import { isIP } from "node:net";
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import {
  COOKIE_CATEGORIES,
  type ContactCookieConsent,
  type CookieCategory,
  type CookieConsentSettings,
  type CookieConsentSnapshot,
  OPTIONAL_COOKIE_CATEGORIES,
  type OptionalCookieCategory,
  type PublicCookieConsent,
  type RecordCookieConsentBody,
  type UpdateCookieConsentSettingsBody,
} from "@courselit/api-contract";
import { categoriesInUse } from "@frontlit/page-builder/consent/core";
import { and, asc, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { StoredCookieBanner } from "./db/schema/schools.js";
import { assertRateLimit } from "./rate-limit.js";
import type { AppDb } from "./types.js";

/**
 * Storefront cookie consent: what the banner shows, its revisions, and the
 * consent log (docs/cookie-consent.md in FrontLit, sections 3, 4 and 8).
 *
 * The banner lists the categories the school's code uses. Its `revision` goes
 * up whenever what it shows changes (categories in use, text, services, the
 * policy link or the language of the default text), and each revision's exact
 * wording is kept as a snapshot that log entries point at.
 */

/** The privacy policy link when the school sets none: its legal page. */
export const DEFAULT_COOKIE_POLICY_URL = "/privacy";
/** Log entries are deleted this many months after they were made (CookieHub). */
export const COOKIE_CONSENT_RETENTION_MONTHS = 12;
/** An unused old revision is kept this long, for visitors on a stale page. */
const STALE_REVISION_GRACE_MS = 24 * 60 * 60 * 1000;
/** Decisions one address may record per school in the window. */
export const COOKIE_CONSENT_RATE_LIMIT = 30;
export const COOKIE_CONSENT_RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_USER_AGENT_LENGTH = 512;
const MAX_LISTED_DECISIONS = 500;

// ---------------------------------------------------------------------------
// Categories in use
// ---------------------------------------------------------------------------

/**
 * The optional categories the banner must list, in display order: each
 * field's categories when it has untagged gated code, plus every category its
 * tagged markup names (`data-category`, other tools' aliases accepted).
 * `necessary` is never listed; it needs no consent. Uses the same rules as
 * the storefront's `InjectedCode`, from the shared consent package.
 */
export function cookieCategoriesInUse(
  fields: ReadonlyArray<{ html: string; categories: readonly CookieCategory[] }>,
): OptionalCookieCategory[] {
  return categoriesInUse(
    fields.map((field) => ({ html: field.html, category: field.categories })),
  );
}

// ---------------------------------------------------------------------------
// Snapshots and revisions
// ---------------------------------------------------------------------------

export type CookieConsentState = {
  locale: string;
  codeInjectionHead: string;
  codeInjectionBody: string;
  codeInjectionHeadCategories: CookieCategory[];
  codeInjectionBodyCategories: CookieCategory[];
  cookieConsentEnabled: boolean;
  cookieBanner: StoredCookieBanner;
  cookieConsentRevision: number;
};

const stateColumns = {
  locale: schema.schools.locale,
  codeInjectionHead: schema.schools.codeInjectionHead,
  codeInjectionBody: schema.schools.codeInjectionBody,
  codeInjectionHeadCategories: schema.schools.codeInjectionHeadCategories,
  codeInjectionBodyCategories: schema.schools.codeInjectionBodyCategories,
  cookieConsentEnabled: schema.schools.cookieConsentEnabled,
  cookieBanner: schema.schools.cookieBanner,
  cookieConsentRevision: schema.schools.cookieConsentRevision,
};

export async function loadCookieConsentState(
  db: AppDb,
  schoolId: string,
): Promise<CookieConsentState | null> {
  const [row] = await db
    .select(stateColumns)
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return row ?? null;
}

export function stateCategoriesInUse(
  state: CookieConsentState,
): OptionalCookieCategory[] {
  return cookieCategoriesInUse([
    { html: state.codeInjectionHead, categories: state.codeInjectionHeadCategories },
    { html: state.codeInjectionBody, categories: state.codeInjectionBodyCategories },
  ]);
}

/** Exactly what the banner shows for this state. Key order is fixed, so two
 * snapshots of the same banner serialize identically. */
export function cookieConsentSnapshot(
  state: CookieConsentState,
): CookieConsentSnapshot {
  const banner = state.cookieBanner ?? {};
  return {
    locale: state.locale,
    title: banner.title ?? null,
    description: banner.description ?? null,
    policyUrl: banner.policyUrl ?? DEFAULT_COOKIE_POLICY_URL,
    categories: stateCategoriesInUse(state).map((id) => ({
      id,
      description: banner.categories?.[id]?.description ?? null,
      services: banner.categories?.[id]?.services ?? null,
    })),
  };
}

export function sameCookieConsentSnapshot(
  a: CookieConsentSnapshot | null | undefined,
  b: CookieConsentSnapshot | null | undefined,
): boolean {
  if (!a || !b) return false;
  const canonical = (s: CookieConsentSnapshot) =>
    JSON.stringify([
      s.locale,
      s.title,
      s.description,
      s.policyUrl,
      s.categories.map((c) => [c.id, c.description, c.services]),
    ]);
  return canonical(a) === canonical(b);
}

/**
 * The revision the banner should be at: a new one when there is something to
 * gate and the snapshot differs from the current revision's. Editing code
 * within the same categories changes nothing the banner shows, so it keeps
 * the revision. Pure, for tests; `refreshCookieConsentRevision` applies it.
 */
export function nextCookieConsentRevision(input: {
  current: number;
  currentSnapshot: CookieConsentSnapshot | null;
  snapshot: CookieConsentSnapshot;
}): number {
  if (input.snapshot.categories.length === 0) return input.current;
  if (sameCookieConsentSnapshot(input.currentSnapshot, input.snapshot)) {
    return input.current;
  }
  return input.current + 1;
}

/**
 * Bumps the school's banner revision when what the banner shows changed, and
 * keeps the new revision's snapshot. Call it inside the transaction that
 * changed the school's code, categories, banner settings or language.
 */
export async function refreshCookieConsentRevision(
  tx: AppDb,
  schoolId: string,
  clock: Clock,
): Promise<number> {
  const [state] = await tx
    .select(stateColumns)
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .for("update")
    .limit(1);
  if (!state) return 0;
  const snapshot = cookieConsentSnapshot(state);
  const [current] = state.cookieConsentRevision
    ? await tx
        .select({ snapshot: schema.cookieConsentRevisions.snapshot })
        .from(schema.cookieConsentRevisions)
        .where(
          and(
            eq(schema.cookieConsentRevisions.schoolId, schoolId),
            eq(schema.cookieConsentRevisions.revision, state.cookieConsentRevision),
          ),
        )
        .limit(1)
    : [];
  const next = nextCookieConsentRevision({
    current: state.cookieConsentRevision,
    currentSnapshot: current?.snapshot ?? null,
    snapshot,
  });
  if (next === state.cookieConsentRevision) return next;
  const now = clock.now();
  await tx.insert(schema.cookieConsentRevisions).values({
    id: uuidv7(clock),
    schoolId,
    revision: next,
    snapshot,
    createdAt: now,
  });
  await tx
    .update(schema.schools)
    .set({ cookieConsentRevision: next })
    .where(eq(schema.schools.id, schoolId));
  return next;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Whether the school's privacy policy page is published, so the default link works. */
export async function hasPublishedPrivacyPage(
  db: AppDb,
  schoolId: string,
): Promise<boolean> {
  const [page] = await db
    .select({ id: schema.websitePages.id })
    .from(schema.websitePages)
    .where(
      and(
        eq(schema.websitePages.schoolId, schoolId),
        eq(schema.websitePages.slug, DEFAULT_COOKIE_POLICY_URL.slice(1)),
        isNotNull(schema.websitePages.publishedAt),
        isNull(schema.websitePages.productId),
        isNull(schema.websitePages.communityId),
      ),
    )
    .limit(1);
  return Boolean(page);
}

export function cookieConsentSettingsDto(
  state: CookieConsentState,
  privacyPublished: boolean,
): CookieConsentSettings {
  const banner = state.cookieBanner ?? {};
  const text = (id: OptionalCookieCategory) => ({
    description: banner.categories?.[id]?.description ?? null,
    services: banner.categories?.[id]?.services ?? null,
  });
  return {
    enabled: state.cookieConsentEnabled,
    revision: state.cookieConsentRevision,
    title: banner.title ?? null,
    description: banner.description ?? null,
    policyUrl: banner.policyUrl ?? null,
    defaultPolicyUrl: privacyPublished ? DEFAULT_COOKIE_POLICY_URL : null,
    categories: {
      preferences: text("preferences"),
      analytics: text("analytics"),
      marketing: text("marketing"),
    },
    categoriesInUse: stateCategoriesInUse(state),
  };
}

/**
 * The banner configuration the storefront receives. `codeVisible` is false
 * when the viewer gets no code (the public response during a trial): there is
 * then nothing to gate and no category is listed.
 */
export function publicCookieConsentFor(
  state: CookieConsentState,
  options: { codeVisible: boolean; privacyPublished: boolean },
): PublicCookieConsent {
  const snapshot = cookieConsentSnapshot(state);
  const usesDefaultPolicy = !state.cookieBanner?.policyUrl;
  return {
    enabled: state.cookieConsentEnabled,
    revision: state.cookieConsentRevision,
    categories: options.codeVisible ? snapshot.categories : [],
    title: snapshot.title,
    description: snapshot.description,
    policyUrl:
      usesDefaultPolicy && !options.privacyPublished ? null : snapshot.policyUrl,
  };
}

/** A copy of the stored banner with the patch applied; null clears a field back to its default. */
export function applyCookieBannerPatch(
  stored: StoredCookieBanner,
  patch: UpdateCookieConsentSettingsBody,
): StoredCookieBanner {
  const next: StoredCookieBanner = {
    ...stored,
    categories: { ...(stored.categories ?? {}) },
  };
  const blankToNull = (value: string | null | undefined) =>
    value === undefined ? undefined : value?.trim() ? value.trim() : null;
  for (const key of ["title", "description", "policyUrl"] as const) {
    const value = blankToNull(patch[key]);
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  for (const id of OPTIONAL_COOKIE_CATEGORIES) {
    const categoryPatch = patch.categories?.[id];
    if (!categoryPatch) continue;
    const current = { ...(next.categories?.[id] ?? {}) };
    for (const key of ["description", "services"] as const) {
      const value = blankToNull(categoryPatch[key]);
      if (value === undefined) continue;
      if (value === null) delete current[key];
      else current[key] = value;
    }
    if (Object.keys(current).length > 0) next.categories![id] = current;
    else delete next.categories![id];
  }
  if (Object.keys(next.categories ?? {}).length === 0) delete next.categories;
  return next;
}

export async function getCookieConsentSettings(
  db: AppDb,
  schoolId: string,
): Promise<
  { ok: true; value: CookieConsentSettings } | { ok: false; error: PlatformError }
> {
  const state = await loadCookieConsentState(db, schoolId);
  if (!state) return { ok: false, error: createPlatformError("not_found") };
  return {
    ok: true,
    value: cookieConsentSettingsDto(state, await hasPublishedPrivacyPage(db, schoolId)),
  };
}

export async function updateCookieConsentSettings(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    body: UpdateCookieConsentSettingsBody;
    requestId?: string;
  },
  clock: Clock,
): Promise<
  { ok: true; value: CookieConsentSettings } | { ok: false; error: PlatformError }
> {
  const [school] = await db
    .select({
      publicId: schema.schools.publicId,
      cookieBanner: schema.schools.cookieBanner,
    })
    .from(schema.schools)
    .where(eq(schema.schools.id, input.schoolId))
    .limit(1);
  if (!school) return { ok: false, error: createPlatformError("not_found") };
  const now = clock.now();
  await db.transaction(async (tx) => {
    const inner = tx as unknown as AppDb;
    await inner
      .update(schema.schools)
      .set({
        cookieBanner: applyCookieBannerPatch(school.cookieBanner ?? {}, input.body),
        ...(input.body.enabled !== undefined
          ? { cookieConsentEnabled: input.body.enabled }
          : {}),
        updatedAt: now,
      })
      .where(eq(schema.schools.id, input.schoolId));
    await refreshCookieConsentRevision(inner, input.schoolId, clock);
    await inner.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "school.updated",
      resourceType: "school",
      resourceId: school.publicId,
      requestId: input.requestId ?? "",
      createdAt: now,
    });
  });
  return getCookieConsentSettings(db, input.schoolId);
}

// ---------------------------------------------------------------------------
// The consent log
// ---------------------------------------------------------------------------

function expandIpv6(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const parts = v4[1]!.split(".").map(Number);
    text = `${text.slice(0, -v4[1]!.length)}${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [
    ...head,
    ...Array(halves.length === 2 ? missing : 0).fill("0"),
    ...tail,
  ];
  const numbers = groups.map((group) => Number.parseInt(group, 16));
  return numbers.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : numbers;
}

/**
 * The address with its host part removed, as Cookiebot stores it: the last 16
 * bits of IPv4 (`203.0.113.7` → `203.0.0.0`) and the last 96 bits of IPv6
 * (`2001:db8:85a3::7` → `2001:db8::`). An IPv4-mapped IPv6 address is treated
 * as IPv4. Null for anything that isn't an IP address.
 */
export function anonymizeIp(raw: string | null | undefined): string | null {
  const address = raw?.trim();
  if (!address) return null;
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".");
    return `${a}.${b}.0.0`;
  }
  if (version !== 6) return null;
  const groups = expandIpv6(address);
  if (!groups) return null;
  const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (mapped) return `${groups[6]! >> 8}.${groups[6]! & 0xff}.0.0`;
  return `${groups[0]!.toString(16)}:${groups[1]!.toString(16)}::`;
}

/** The accepted categories as stored: `necessary` first, our order, no repeats. */
export function normalizeConsentCategories(
  categories: readonly CookieCategory[],
): CookieCategory[] {
  const accepted = new Set<CookieCategory>(["necessary", ...categories]);
  return COOKIE_CATEGORIES.filter((category) => accepted.has(category));
}

/**
 * Whether the decision matches its action: rejecting all accepts nothing
 * optional, and accepting all accepts every category the banner listed.
 */
export function consentDecisionIsConsistent(
  decision: { action: RecordCookieConsentBody["action"]; categories: CookieCategory[] },
  listed: readonly OptionalCookieCategory[],
): boolean {
  if (decision.action === "reject_all") {
    return decision.categories.every((category) => category === "necessary");
  }
  if (decision.action === "accept_all") {
    return listed.every((category) => decision.categories.includes(category));
  }
  return true;
}

/**
 * Records one banner decision. The revision must be one the school's banner
 * really had. The address is anonymized before it is stored. A signed-in
 * learner is attached, along with their earlier anonymous decisions from the
 * same consent cookie.
 */
export async function recordCookieConsent(
  db: AppDb,
  input: {
    schoolId: string;
    body: RecordCookieConsentBody;
    clientIp: string | null;
    userAgent: string | null;
    schoolAccountId: string | null;
  },
  clock: Clock,
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  const limited = await assertRateLimit(
    db,
    {
      schoolId: input.schoolId,
      userId: input.clientIp || "unknown",
      scope: "cookie_consent",
      action: "record",
      subjectId: input.schoolId,
      windowMs: COOKIE_CONSENT_RATE_WINDOW_MS,
      limit: COOKIE_CONSENT_RATE_LIMIT,
    },
    clock,
  );
  if (!limited.ok) return limited;
  const [revision] = await db
    .select({ snapshot: schema.cookieConsentRevisions.snapshot })
    .from(schema.cookieConsentRevisions)
    .where(
      and(
        eq(schema.cookieConsentRevisions.schoolId, input.schoolId),
        eq(schema.cookieConsentRevisions.revision, input.body.revision),
      ),
    )
    .limit(1);
  if (!revision) {
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "unknown_revision" },
      }),
    };
  }
  const categories = normalizeConsentCategories(input.body.categories);
  if (
    !consentDecisionIsConsistent(
      { action: input.body.action, categories },
      revision.snapshot.categories.map((category) => category.id),
    )
  ) {
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "categories_do_not_match_action" },
      }),
    };
  }
  await db.insert(schema.cookieConsentLog).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    consentId: input.body.consentId,
    schoolAccountId: input.schoolAccountId,
    revision: input.body.revision,
    categories,
    action: input.body.action,
    anonymizedIp: anonymizeIp(input.clientIp),
    userAgent: input.userAgent?.trim().slice(0, MAX_USER_AGENT_LENGTH) || null,
    createdAt: clock.now(),
  });
  if (input.schoolAccountId) {
    await linkCookieConsents(db, {
      schoolId: input.schoolId,
      schoolAccountId: input.schoolAccountId,
      consentId: input.body.consentId,
    });
  }
  return { ok: true };
}

/**
 * Attaches the learner to this school's anonymous decisions made with their
 * consent cookie. Entries that already belong to someone are never taken over,
 * and another school's entries are never touched.
 */
export async function linkCookieConsents(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; consentId: string },
): Promise<number> {
  const linked = await db
    .update(schema.cookieConsentLog)
    .set({ schoolAccountId: input.schoolAccountId })
    .where(
      and(
        eq(schema.cookieConsentLog.schoolId, input.schoolId),
        eq(schema.cookieConsentLog.consentId, input.consentId),
        isNull(schema.cookieConsentLog.schoolAccountId),
      ),
    )
    .returning({ id: schema.cookieConsentLog.id });
  return linked.length;
}

/** A learner's decisions with what the banner showed for each, newest first
 * unless `oldestFirst`. */
export async function learnerCookieConsents(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    limit: number;
    oldestFirst?: boolean;
  },
): Promise<ContactCookieConsent[]> {
  const order = input.oldestFirst ? asc : desc;
  const rows = await db
    .select({
      entry: schema.cookieConsentLog,
      snapshot: schema.cookieConsentRevisions.snapshot,
    })
    .from(schema.cookieConsentLog)
    .leftJoin(
      schema.cookieConsentRevisions,
      and(
        eq(schema.cookieConsentRevisions.schoolId, schema.cookieConsentLog.schoolId),
        eq(schema.cookieConsentRevisions.revision, schema.cookieConsentLog.revision),
      ),
    )
    .where(
      and(
        eq(schema.cookieConsentLog.schoolId, input.schoolId),
        eq(schema.cookieConsentLog.schoolAccountId, input.schoolAccountId),
      ),
    )
    .orderBy(
      order(schema.cookieConsentLog.createdAt),
      order(schema.cookieConsentLog.id),
    )
    .limit(input.limit);
  return rows.map(({ entry, snapshot }) => ({
    id: entry.id,
    consentId: entry.consentId,
    revision: entry.revision,
    categories: entry.categories,
    action: entry.action,
    anonymizedIp: entry.anonymizedIp,
    userAgent: entry.userAgent,
    recordedAt: entry.createdAt.toISOString(),
    shown: snapshot ?? null,
  }));
}

/** The contact page's cookie consent card. */
export async function listContactCookieConsents(
  db: AppDb,
  input: { schoolId: string; contactId: string },
): Promise<
  | { ok: true; value: { items: ContactCookieConsent[] } }
  | { ok: false; error: PlatformError }
> {
  const [account] = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, input.schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${input.contactId} OR ${schema.schoolAccounts.id}::text = ${input.contactId})`,
        sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
      ),
    )
    .limit(1);
  if (!account) return { ok: false, error: createPlatformError("not_found") };
  return {
    ok: true,
    value: {
      items: await learnerCookieConsents(db, {
        schoolId: input.schoolId,
        schoolAccountId: account.id,
        limit: MAX_LISTED_DECISIONS,
      }),
    },
  };
}

/** The moment before which log entries are deleted. */
export function cookieConsentRetentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - COOKIE_CONSENT_RETENTION_MONTHS);
  return cutoff;
}

/**
 * Retention (worker, hourly): deletes log entries 12 months after they were
 * made, then revision snapshots no entry points at any more. A school's
 * current revision always stays, and a just-replaced one gets a day's grace.
 */
export async function pruneCookieConsentRecords(
  db: AppDb,
  clock: Clock,
): Promise<{ entries: number; revisions: number }> {
  const now = clock.now();
  const entries = await db
    .delete(schema.cookieConsentLog)
    .where(lt(schema.cookieConsentLog.createdAt, cookieConsentRetentionCutoff(now)))
    .returning({ id: schema.cookieConsentLog.id });
  const graceStart = new Date(now.getTime() - STALE_REVISION_GRACE_MS);
  const revisions = await db
    .delete(schema.cookieConsentRevisions)
    .where(
      and(
        lt(schema.cookieConsentRevisions.createdAt, graceStart),
        sql`NOT EXISTS (
          SELECT 1 FROM ${schema.cookieConsentLog}
          WHERE ${schema.cookieConsentLog.schoolId} = ${schema.cookieConsentRevisions.schoolId}
            AND ${schema.cookieConsentLog.revision} = ${schema.cookieConsentRevisions.revision}
        )`,
        sql`NOT EXISTS (
          SELECT 1 FROM ${schema.schools}
          WHERE ${schema.schools.id} = ${schema.cookieConsentRevisions.schoolId}
            AND ${schema.schools.cookieConsentRevision} = ${schema.cookieConsentRevisions.revision}
        )`,
      ),
    )
    .returning({ id: schema.cookieConsentRevisions.id });
  return { entries: entries.length, revisions: revisions.length };
}
