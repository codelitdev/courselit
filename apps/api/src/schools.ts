import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import {
  type CheckoutMarketingBox,
  type CodeSnippetInput,
  type MediaRef,
  type SchoolCodeInjection,
  trialCapability,
} from "@courselit/api-contract";
import { type LearnerLocale, resolveLearnerLocale } from "@courselit/learner-i18n/locales";
import { and, eq, inArray, ne } from "drizzle-orm";
import { newCodeSnippetId, normalizeCodeSnippets } from "./code-snippets.js";
import { refreshCookieConsentRevision } from "./cookie-consent.js";
import { userPicture } from "./account-images.js";
import * as schema from "./db/schema/index.js";
import type { SchoolStatus } from "./db/schema/schools.js";
import { normalizeEmail } from "./invitations.js";
import { insertSchoolOnboarding } from "./onboarding.js";
import {
  PAYMENT_WEBHOOK_PROVIDERS,
  paymentWebhookUrl,
  paymentWebhookIsLive,
  registerPaymentWebhook,
  WebhookRegistrationError,
} from "./payment-webhooks.js";
import {
  type PaymentProvider,
  parseStoredPaymentSettings,
  providerSettingsDto,
  type StoredPaymentSettings,
} from "./payments.js";
import { capabilityFromSettings } from "./plan-trials.js";
import {
  type CourseLitPermission,
  OWNER_PERMISSIONS,
  parsePermissions,
  serializePermissions,
} from "./permissions.js";
import {
  CONTACT_PUBLIC_ID_PREFIX,
  SCHOOL_PUBLIC_ID_PREFIX,
} from "./public-id-prefixes.js";
import { schoolHasPaidPayments } from "./revenue.js";
import { normalizeRequestHostname, platformSubdomainFromHost } from "./school-host.js";
import {
  SCHOOL_CREATION_WINDOW_MS,
  schoolCreationsPerDay,
  schoolCreationsToday,
} from "./school-trials.js";
import { rateLimitedError, windowRetryAfterSeconds } from "./rate-limit-retry.js";
import { sendLitConfig } from "./sendlit-client.js";
import { provisionSchoolCommunity } from "./spaces.js";
import type { AppDb } from "./types.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";
import { provisionWebsite } from "./website.js";
import { LEARNER_UPLOAD_LIMIT_DEFAULT } from "./storage.js";
import { isReservedSubdomain } from "@courselit/api-contract/school-subdomain";
import { subdomainsHeldFrom } from "./held-subdomains.js";

export type SchoolDto = {
  id: string;
  name: string;
  subdomain: string;
  storefrontHost: string | null;
  /** Where the storefront is reached, e.g. `https://school.example.com`. */
  storefrontOrigin: string | null;
  status: SchoolStatus;
  locale: LearnerLocale;
  currency: string;
  /** IANA zone; null until the team picks one. */
  timeZone: string | null;
  hideCourseLitBranding: boolean;
  hideFromSearch: boolean;
  blockAiTraining: boolean;
  redirectDefaultDomain: boolean;
  checkoutMarketingBox: CheckoutMarketingBox;
  learnerUploadLimitBytes: number;
  permissions?: CourseLitPermission[];
  /** Whether the caller owns this school (owner-only settings such as API keys). */
  isOwner?: boolean;
  selected?: boolean;
  website?: {
    logo: MediaRef | null;
  };
};

type SchoolWebsiteDto = NonNullable<SchoolDto["website"]>;

export function defaultStorefrontHost(subdomain: string): string | null {
  const configuredDomain = process.env.PLATFORM_SITE_DOMAIN?.trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");
  const domain =
    configuredDomain || (process.env.NODE_ENV === "development" ? "localhost" : null);
  return domain ? `${subdomain}.${domain}` : null;
}

/** The storefront origin for a host. Local setups serve the storefront on a
 * non-standard port, set with `STOREFRONT_PORT`. */
export function storefrontOriginForHost(host: string | null): string | null {
  if (!host) return null;
  const port = process.env.STOREFRONT_PORT?.trim();
  const scheme = /(^|\.)localhost$/.test(host) ? "http" : "https";
  return `${scheme}://${host}${port ? `:${port}` : ""}`;
}

export function toSchoolDto(
  row: typeof schema.schools.$inferSelect,
  selected?: boolean,
  permissions?: readonly CourseLitPermission[],
  website?: SchoolWebsiteDto,
  storefrontHost: string | null = defaultStorefrontHost(row.subdomain),
): SchoolDto {
  return {
    id: row.publicId,
    name: row.name,
    subdomain: row.subdomain,
    storefrontHost,
    storefrontOrigin: storefrontOriginForHost(storefrontHost),
    status: row.status,
    // Free text in the table (imports can hold any value): always a supported code out.
    locale: resolveLearnerLocale(row.locale),
    currency: row.currency,
    timeZone: row.timeZone,
    hideCourseLitBranding: row.hideCourseLitBranding,
    hideFromSearch: row.hideFromSearch,
    blockAiTraining: row.blockAiTraining,
    redirectDefaultDomain: row.redirectDefaultDomain,
    checkoutMarketingBox: checkoutMarketingBoxOf(row.checkoutMarketingBox),
    learnerUploadLimitBytes: row.learnerUploadLimitBytes,
    ...(permissions === undefined ? {} : { permissions: [...permissions] }),
    ...(selected === undefined ? {} : { selected }),
    ...(website === undefined ? {} : { website }),
  };
}

/**
 * The email of the one account that may create a self-hosted installation's
 * school (`SUPER_ADMIN_EMAIL`), normalized, or null when it isn't set. The API
 * refuses to start in `oss` mode without it (runtime.ts).
 */
export function superAdminEmail(
  value: string | undefined = process.env.SUPER_ADMIN_EMAIL,
): string | null {
  const email = value?.trim();
  return email ? normalizeEmail(email) : null;
}

/**
 * Why this account can't create a school on a self-hosted installation
 * (`oss` mode), or null when it can. An installation runs one school, and only
 * the account with the verified `SUPER_ADMIN_EMAIL` creates it. Deleted
 * schools don't count, so the super admin can start over.
 */
export async function selfHostedSchoolCreationRefusal(
  db: AppDb,
  principalId: string,
  adminEmail: string | null = superAdminEmail(),
): Promise<PlatformError | null> {
  const refusal = createPlatformError("forbidden", {
    safeDetails: { reason: "school_limit_reached" },
  });
  if (!adminEmail) return refusal;
  const [account] = await db
    .select({ email: schema.user.email, emailVerified: schema.user.emailVerified })
    .from(schema.user)
    .where(eq(schema.user.id, principalId))
    .limit(1);
  if (!account?.emailVerified || normalizeEmail(account.email) !== adminEmail) {
    return refusal;
  }
  const [existing] = await db
    .select({ id: schema.schools.id })
    .from(schema.schools)
    .where(ne(schema.schools.status, "deleted"))
    .limit(1);
  return existing ? refusal : null;
}

/** Whether this account may create a school now; Cloud's rate limit isn't checked here. */
export async function canCreateSchool(
  db: AppDb,
  principalId: string,
  billingMode: "cloud" | "oss",
): Promise<boolean> {
  if (billingMode === "cloud") return true;
  return (await selfHostedSchoolCreationRefusal(db, principalId)) === null;
}

/**
 * The rate limit error when the account has used up its daily school
 * creations (S15), naming the limit and when the next one is allowed.
 */
export async function schoolCreationRefusal(
  db: AppDb,
  principalId: string,
  clock: Clock,
  limit = schoolCreationsPerDay(),
): Promise<PlatformError | null> {
  const created = await schoolCreationsToday(db, principalId, clock);
  if (created.length < limit) return null;
  return rateLimitedError(
    "school_creation_limit",
    windowRetryAfterSeconds(created, limit, SCHOOL_CREATION_WINDOW_MS, clock.now()),
    { limit, windowHours: SCHOOL_CREATION_WINDOW_MS / 3_600_000 },
  );
}

export async function createSchool(
  db: AppDb,
  input: {
    name: string;
    subdomain: string;
    locale: string;
    currency: string;
    principalId: string;
    requestId: string;
    /**
     * Set by the public create-school route. In `cloud` mode every school
     * waits for checkout (`pending_checkout`), where the account's first
     * checkout includes the trial; school creation is also rate-limited. In
     * `oss` mode only the super admin creates the installation's one school.
     * Internal callers (imports, tests) leave it unset and get an active school.
     */
    billingMode?: "cloud" | "oss";
  },
  clock: Clock,
): Promise<{ ok: true; value: SchoolDto } | { ok: false; error: PlatformError }> {
  if (input.billingMode === "cloud") {
    const refusal = await schoolCreationRefusal(db, input.principalId, clock);
    if (refusal) return { ok: false, error: refusal };
  }
  if (input.billingMode === "oss") {
    const refusal = await selfHostedSchoolCreationRefusal(db, input.principalId);
    if (refusal) return { ok: false, error: refusal };
  }
  const duplicate = await db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.subdomain, input.subdomain))
    .limit(1);
  // A reserved subdomain, or one held after its school was deleted, is refused
  // like a taken one (S19), also for staff imports.
  if (
    duplicate[0] ||
    isReservedSubdomain(input.subdomain) ||
    (await subdomainsHeldFrom(db, [input.subdomain], input.principalId, clock.now())).length > 0
  ) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "subdomain_taken" },
      }),
    };
  }
  const now = clock.now();
  const schoolId = uuidv7(clock);
  const publicId = createPublicId(SCHOOL_PUBLIC_ID_PREFIX, clock);
  const row = {
    id: schoolId,
    publicId,
    name: input.name,
    subdomain: input.subdomain,
    // Every hosted school waits for its owner's checkout; the account's first
    // checkout includes the trial (school-trials.ts).
    status: (input.billingMode === "cloud"
      ? "pending_checkout"
      : "active") as SchoolStatus,
    locale: resolveLearnerLocale(input.locale),
    currency: input.currency,
    timeZone: null,
    loginMethods: ["email" as const],
    paymentSettingsEncrypted: null,
    codeSnippets: [],
    cookieConsentEnabled: true,
    cookieBanner: {},
    cookieConsentRevision: 0,
    hideCourseLitBranding: false,
    hideFromSearch: false,
    blockAiTraining: true,
    redirectDefaultDomain: false,
    checkoutMarketingBox: "ticked",
    learnerUploadLimitBytes: LEARNER_UPLOAD_LIMIT_DEFAULT,
    graceEndsAt: null,
    suspendedReason: null,
    lastPlan: null,
    lastPlanAt: null,
    createdAt: now,
    updatedAt: now,
  };

  await db.transaction(async (tx) => {
    await tx.insert(schema.schools).values(row);
    await insertSchoolOnboarding(tx as AppDb, schoolId, now);
    await tx.insert(schema.schoolHosts).values({
      id: uuidv7(clock),
      schoolId,
      hostname: input.subdomain,
      kind: "subdomain",
      verificationStatus: "verified",
      verifiedAt: now,
      isPrimary: true,
      createdAt: now,
      updatedAt: now,
    });

    const [owner] = await tx
      .select({ email: schema.user.email, name: schema.user.name, image: schema.user.image })
      .from(schema.user)
      .where(eq(schema.user.id, input.principalId))
      .limit(1);
    const ownerEmail = owner?.email ?? "";
    const ownerName = owner?.name?.trim() || ownerEmail.split("@", 1)[0]?.trim() || "Owner";
    const schoolAccountId = uuidv7(clock);
    const ownerAccountPublicId = createPublicId(CONTACT_PUBLIC_ID_PREFIX, clock);

    await tx.insert(schema.schoolAccounts).values({
      id: schoolAccountId,
      publicId: ownerAccountPublicId,
      schoolId,
      userId: input.principalId,
      email: normalizeEmail(ownerEmail),
      displayName: ownerName,
      bio: "",
      avatar: await userPicture(tx as unknown as AppDb, {
        userId: input.principalId,
        image: owner?.image,
      }),
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    const membershipId = uuidv7(clock);
    const membershipPublicId = createPublicId("mem", clock);
    await tx.insert(schema.memberships).values({
      id: membershipId,
      publicId: membershipPublicId,
      schoolId,
      schoolAccountId,
      isOwner: true,
      permissions: [],
      presetId: "full_access",
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: input.principalId,
      action: "school.created",
      resourceType: "school",
      resourceId: publicId,
      requestId: input.requestId ?? "",
      createdAt: now,
    });
    await tx
      .delete(schema.selectedSchools)
      .where(eq(schema.selectedSchools.userId, input.principalId));
    await tx
      .insert(schema.selectedSchools)
      .values({ userId: input.principalId, schoolId });

    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: input.principalId,
      action: "learner.owner_profile_provisioned",
      resourceType: "learner",
      resourceId: ownerAccountPublicId,
      requestId: input.requestId ?? "",
      createdAt: now,
    });
    await provisionWebsite(tx as AppDb, { schoolId }, clock);
    await provisionSchoolCommunity(
      tx as AppDb,
      {
        schoolId,
        schoolName: input.name,
        principalId: input.principalId,
        schoolAccountId,
        schoolAccountPublicId: ownerAccountPublicId,
      },
      clock,
    );

    await queueSendLitProvisioning(tx as AppDb, { schoolId, publicId, name: input.name }, clock);
  });
  return { ok: true, value: toSchoolDto(row, true) };
}

/**
 * Records the school's SendLit integration and queues the job that creates
 * its SendLit team. The worker runs it; contact syncs wait until it's ready.
 */
export async function queueSendLitProvisioning(
  db: AppDb,
  school: { schoolId: string; publicId: string; name: string },
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  const sendLit = sendLitConfig();
  const configured = Boolean(sendLit.server && sendLit.provisioningApiKey);
  await db.insert(schema.schoolIntegrations).values({
    id: uuidv7(clock),
    schoolId: school.schoolId,
    provider: "sendlit",
    server: sendLit.server ?? "",
    externalId: school.publicId,
    status: configured ? "pending" : "action_required",
    lastError: configured ? null : "SENDLIT_CONFIGURATION_MISSING",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(clock),
    schoolId: school.schoolId,
    provider: "sendlit",
    type: "provision_sendlit",
    payload: { externalId: school.publicId, name: school.name },
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

export async function listSchoolsForUser(
  db: AppDb,
  principalId: string,
): Promise<SchoolDto[]> {
  const selectedRows = await db
    .select({ publicId: schema.schools.publicId })
    .from(schema.selectedSchools)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.selectedSchools.schoolId))
    .where(eq(schema.selectedSchools.userId, principalId))
    .limit(1);
  const selectedTenantPublicId = selectedRows[0]?.publicId;
  const rows = await db
    .select({
      school: schema.schools,
      membership: schema.memberships,
      websiteLogo: schema.websiteSettings.logo,
    })
    .from(schema.memberships)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.memberships.schoolId))
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .leftJoin(
      schema.websiteSettings,
      eq(schema.websiteSettings.schoolId, schema.schools.id),
    )
    .where(
      and(
        eq(schema.schoolAccounts.userId, principalId),
        eq(schema.schoolAccounts.status, "active"),
      ),
    );
  const schoolIds = rows.map((row) => row.school.id);
  const verifiedCustomHosts = schoolIds.length
    ? await db
        .select({ schoolId: schema.schoolHosts.schoolId, hostname: schema.schoolHosts.hostname })
        .from(schema.schoolHosts)
        .where(
          and(
            inArray(schema.schoolHosts.schoolId, schoolIds),
            eq(schema.schoolHosts.kind, "custom"),
            eq(schema.schoolHosts.verificationStatus, "verified"),
          ),
        )
    : [];
  const customHostBySchoolId = new Map(
    verifiedCustomHosts.map((host) => [host.schoolId, host.hostname]),
  );
  return rows.map((row) => ({
    ...toSchoolDto(
      row.school,
      row.school.publicId === selectedTenantPublicId,
      row.membership.isOwner
        ? OWNER_PERMISSIONS
        : [...parsePermissions(row.membership.permissions)],
      { logo: row.websiteLogo ?? null },
      customHostBySchoolId.get(row.school.id) ?? defaultStorefrontHost(row.school.subdomain),
    ),
    isOwner: row.membership.isOwner,
  }));
}

/** Load an active school by its public id (`sch_...`) only. Subdomains and
 * hostnames are not school ids; hosts resolve only via `resolveSchoolByHost`. */
export async function loadSchoolByPublicId(db: AppDb, publicId: string) {
  const identifier = publicId.trim();
  if (!identifier) return null;
  const [row] = await db
    .select()
    .from(schema.schools)
    .where(
      and(eq(schema.schools.publicId, identifier), ne(schema.schools.status, "deleted")),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The single host -> school mapping (`GET /v1/public/resolve-host`). A
 * verified custom domain wins; otherwise a single-label subdomain of
 * `PLATFORM_SITE_DOMAIN` (or `<label>.localhost` for development) resolves by
 * school subdomain. Everything else, including internal service hosts, is
 * unknown. No other API route selects a school from the request host.
 */
export async function resolveSchoolByHost(db: AppDb, rawHost: string) {
  const hostname = normalizeRequestHostname(rawHost);
  if (!hostname) return null;
  const [custom] = await db
    .select({ school: schema.schools })
    .from(schema.schoolHosts)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolHosts.schoolId))
    .where(
      and(
        eq(schema.schoolHosts.hostname, hostname),
        eq(schema.schoolHosts.kind, "custom"),
        eq(schema.schoolHosts.verificationStatus, "verified"),
        ne(schema.schools.status, "deleted"),
      ),
    )
    .limit(1);
  if (custom) return custom.school;
  const subdomain = platformSubdomainFromHost(hostname);
  if (!subdomain) return null;
  const [school] = await db
    .select()
    .from(schema.schools)
    .where(
      and(eq(schema.schools.subdomain, subdomain), ne(schema.schools.status, "deleted")),
    )
    .limit(1);
  return school ?? null;
}

/** The school's custom domain, once its DNS records are verified. */
export async function verifiedCustomHostname(
  db: AppDb,
  schoolId: string,
): Promise<string | null> {
  const [host] = await db
    .select({ hostname: schema.schoolHosts.hostname })
    .from(schema.schoolHosts)
    .where(
      and(
        eq(schema.schoolHosts.schoolId, schoolId),
        eq(schema.schoolHosts.kind, "custom"),
        eq(schema.schoolHosts.verificationStatus, "verified"),
      ),
    )
    .limit(1);
  return host?.hostname ?? null;
}

/**
 * How `rawHost` relates to the school's main address. A verified custom domain
 * is the main address; the default subdomain then redirects to it or, with the
 * redirect off, still serves the site but stays out of search results.
 */
export async function canonicalHostState(
  db: AppDb,
  school: Pick<typeof schema.schools.$inferSelect, "id" | "redirectDefaultDomain">,
  rawHost: string,
): Promise<{ canonicalOrigin: string | null; redirect: boolean }> {
  const custom = await verifiedCustomHostname(db, school.id);
  if (!custom || custom === normalizeRequestHostname(rawHost)) {
    return { canonicalOrigin: null, redirect: false };
  }
  return {
    canonicalOrigin: storefrontOriginForHost(custom),
    redirect: school.redirectDefaultDomain,
  };
}

/**
 * Updates a school's own settings: its currency, time zone, whether to hide the
 * CourseLit badge, and how search engines and AI crawlers treat its site.
 * The caller checks the plan before turning the badge off.
 */
/** The school's checkout marketing box, read from free text in the table:
 * anything unexpected falls back to the default, a ticked box. */
export function checkoutMarketingBoxOf(
  value: string | null | undefined,
): CheckoutMarketingBox {
  return value === "unticked" || value === "hidden" ? value : "ticked";
}

export async function updateSchool(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    locale?: LearnerLocale;
    currency?: string;
    /** An IANA zone, already validated and canonicalized by the contract. */
    timeZone?: string;
    hideCourseLitBranding?: boolean;
    hideFromSearch?: boolean;
    blockAiTraining?: boolean;
    redirectDefaultDomain?: boolean;
    checkoutMarketingBox?: CheckoutMarketingBox;
    learnerUploadLimitBytes?: number;
    requestId?: string;
  },
  clock: Clock,
): Promise<{ ok: true; value: SchoolDto } | { ok: false; error: PlatformError }> {
  const normalizedCurrency = input.currency?.trim().toUpperCase();
  if (normalizedCurrency !== undefined && normalizedCurrency.length !== 3) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }

  const [school] = await db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.id, input.schoolId))
    .limit(1);

  if (!school) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  if (
    normalizedCurrency !== undefined &&
    normalizedCurrency !== school.currency.toUpperCase() &&
    (await schoolHasPaidPayments(db, school.id))
  ) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "currency_locked" },
      }),
    };
  }
  if (
    input.redirectDefaultDomain === true &&
    !(await verifiedCustomHostname(db, school.id))
  ) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "verified_custom_domain_required" },
      }),
    };
  }

  const now = clock.now();
  let updatedRow: typeof schema.schools.$inferSelect | undefined;

  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.schools)
      .set({
        ...(input.locale === undefined ? {} : { locale: input.locale }),
        ...(normalizedCurrency === undefined ? {} : { currency: normalizedCurrency }),
        ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
        ...(input.hideCourseLitBranding === undefined
          ? {}
          : { hideCourseLitBranding: input.hideCourseLitBranding }),
        ...(input.hideFromSearch === undefined
          ? {}
          : { hideFromSearch: input.hideFromSearch }),
        ...(input.blockAiTraining === undefined
          ? {}
          : { blockAiTraining: input.blockAiTraining }),
        ...(input.redirectDefaultDomain === undefined
          ? {}
          : { redirectDefaultDomain: input.redirectDefaultDomain }),
        ...(input.checkoutMarketingBox === undefined
          ? {}
          : { checkoutMarketingBox: input.checkoutMarketingBox }),
        ...(input.learnerUploadLimitBytes === undefined
          ? {}
          : { learnerUploadLimitBytes: input.learnerUploadLimitBytes }),
        updatedAt: now,
      })
      .where(eq(schema.schools.id, input.schoolId))
      .returning();
    updatedRow = row;
    // The banner's default text follows the learner language.
    if (input.locale !== undefined && input.locale !== school.locale) {
      await refreshCookieConsentRevision(tx as unknown as AppDb, school.id, clock);
    }

    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: school.id,
      actorId: input.actorId,
      action: "school.updated",
      resourceType: "school",
      resourceId: school.publicId,
      requestId: input.requestId ?? "",
      createdAt: now,
    });
  });

  return { ok: true, value: toSchoolDto(updatedRow!, true) };
}

export async function getSchoolPaymentSettings(
  db: AppDb,
  schoolId: string,
  paymentProviderOverride?: PaymentProvider,
) {
  const rows = await db
    .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!rows[0]) return { ok: false as const, error: createPlatformError("not_found") };
  return {
    ok: true as const,
    value: {
      ...providerSettingsDto(parseStoredPaymentSettings(rows[0].paymentSettingsEncrypted)),
      currencyLocked: await schoolHasPaidPayments(db, schoolId),
      // What the selected provider can do for free trials, so the plan
      // editor offers only what checkout can honour.
      trials: capabilityFromSettings(
        rows[0].paymentSettingsEncrypted,
        paymentProviderOverride,
      ),
    },
  };
}

export type SchoolCodeInjectionDto = SchoolCodeInjection;

const codeInjectionColumns = {
  codeSnippets: schema.schools.codeSnippets,
};

export async function getSchoolCodeInjection(
  db: AppDb,
  schoolId: string,
): Promise<
  { ok: true; value: SchoolCodeInjectionDto } | { ok: false; error: PlatformError }
> {
  const rows = await db
    .select(codeInjectionColumns)
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!rows[0]) return { ok: false, error: createPlatformError("not_found") };
  return { ok: true, value: rows[0] };
}

/**
 * Replaces the school's code snippets with `codeSnippets`, in that order,
 * giving a new id to each snippet without one. When what the cookie banner
 * shows changes (a category coming into or out of use, or a snippet name it
 * lists as a service), its revision goes up, so visitors are asked again;
 * editing only code within the same categories does not.
 */
export async function updateSchoolCodeInjection(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    codeSnippets: CodeSnippetInput[];
    requestId?: string;
  },
  clock: Clock,
): Promise<
  { ok: true; value: SchoolCodeInjectionDto } | { ok: false; error: PlatformError }
> {
  const [school] = await db
    .select({ id: schema.schools.id, publicId: schema.schools.publicId })
    .from(schema.schools)
    .where(eq(schema.schools.id, input.schoolId))
    .limit(1);
  if (!school) return { ok: false, error: createPlatformError("not_found") };

  const now = clock.now();
  const codeSnippets = normalizeCodeSnippets(input.codeSnippets, () =>
    newCodeSnippetId(clock),
  );

  let updated: SchoolCodeInjectionDto | undefined;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.schools)
      .set({ codeSnippets, updatedAt: now })
      .where(eq(schema.schools.id, input.schoolId))
      .returning(codeInjectionColumns);
    updated = row;
    await refreshCookieConsentRevision(tx as unknown as AppDb, school.id, clock);
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: school.id,
      actorId: input.actorId,
      action: "school.updated",
      resourceType: "school",
      resourceId: school.publicId,
      requestId: input.requestId ?? "",
      createdAt: now,
    });
  });

  return { ok: true, value: updated! };
}

export type PaymentSettingsPatch = {
  provider?: "stripe" | "razorpay" | null;
  stripe?: { publishableKey?: string; secretKey?: string };
  razorpay?: { keyId?: string; keySecret?: string };
};

function mergeSecretGroup<T extends Record<string, string | undefined>>(
  current: T | undefined,
  patch: T | undefined,
): T | undefined {
  if (!patch) return current;
  const merged = { ...(current ?? {}) } as T;
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value === "string" && value.trim()) {
      (merged as Record<string, string>)[key] = value.trim();
    }
  }
  return merged;
}

/**
 * The first key the selected provider still lacks once this save is applied,
 * as `provider.key`, or null. Checkout can't take money without both keys, so
 * a save that picks a provider or changes its keys must leave them complete
 * (#1164). A save that touches neither is left alone.
 */
export function missingPaymentKey(
  next: StoredPaymentSettings,
  patch: PaymentSettingsPatch,
): string | null {
  const touched =
    patch.provider !== undefined || patch.stripe !== undefined || patch.razorpay !== undefined;
  if (!touched) return null;
  const required: Array<[string, string | undefined]> =
    next.provider === "stripe"
      ? [
          ["publishableKey", next.stripe?.publishableKey],
          ["secretKey", next.stripe?.secretKey],
        ]
      : next.provider === "razorpay"
        ? [
            ["keyId", next.razorpay?.keyId],
            ["keySecret", next.razorpay?.keySecret],
          ]
        : [];
  const missing = required.find(([, value]) => !value);
  return missing ? `${next.provider}.${missing[0]}` : null;
}

/** The saved keys a provider's webhook is registered with. */
const WEBHOOK_CREDENTIALS = {
  stripe: ["secretKey"],
  razorpay: ["keyId", "keySecret"],
} as const;

/**
 * Register the payment webhook on the school's own provider account when its
 * keys are saved. A save that names the provider again (even with no
 * changes) retries a registration that failed, points at an old URL, or was
 * deleted or disabled at the provider. The
 * keys are saved either way; a failure is kept for the settings page.
 */
async function connectPaymentWebhooks(
  current: StoredPaymentSettings,
  next: StoredPaymentSettings,
  patch: PaymentSettingsPatch,
  schoolPublicId: string,
) {
  for (const provider of PAYMENT_WEBHOOK_PROVIDERS) {
    if (!patch[provider]) continue;
    const before = current[provider] as Record<string, string | undefined> | undefined;
    const group = next[provider] as Record<string, string | undefined> | undefined;
    const keys = WEBHOOK_CREDENTIALS[provider];
    const credentialsChanged = keys.some((key) => group?.[key] !== before?.[key]);
    const ready = keys.every((key) => Boolean(group?.[key]));
    if (!group || !ready) continue;
    const connected =
      Boolean(before?.webhookSecret) && before?.webhookUrl === paymentWebhookUrl(provider);
    // The webhook may have been deleted or disabled on the provider's
    // dashboard since it was registered; a save puts it back.
    if (connected && !credentialsChanged && (await paymentWebhookIsLive(provider, next))) continue;
    try {
      const webhook = await registerPaymentWebhook(provider, next, schoolPublicId);
      (next as Record<string, unknown>)[provider] = {
        ...group,
        webhookSecret: webhook.secret,
        webhookEndpointId: webhook.endpointId,
        webhookUrl: webhook.url,
        webhookError: undefined,
      };
    } catch (error) {
      const message =
        error instanceof WebhookRegistrationError ? error.message : "Couldn't register the webhook.";
      // A webhook on the previous account can't verify the new account's
      // events, so it no longer counts as connected.
      (next as Record<string, unknown>)[provider] = credentialsChanged
        ? { ...group, webhookSecret: undefined, webhookEndpointId: undefined, webhookUrl: undefined, webhookError: message }
        : { ...group, webhookError: message };
    }
  }
}

export async function updateSchoolPaymentSettings(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    settings: PaymentSettingsPatch;
    requestId?: string;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
) {
  const school = (
    await db
      .select()
      .from(schema.schools)
      .where(eq(schema.schools.id, input.schoolId))
      .limit(1)
  )[0];
  if (!school) return { ok: false as const, error: createPlatformError("not_found") };
  const current = parseStoredPaymentSettings(school.paymentSettingsEncrypted);
  const next: StoredPaymentSettings = {
    ...current,
    ...(input.settings.provider === undefined
      ? {}
      : { provider: input.settings.provider }),
    stripe: mergeSecretGroup(current.stripe, input.settings.stripe),
    razorpay: mergeSecretGroup(current.razorpay, input.settings.razorpay),
  };
  const missingKey = paymentProviderOverride ? null : missingPaymentKey(next, input.settings);
  if (missingKey) {
    return {
      ok: false as const,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "payment_keys_required", field: missingKey },
      }),
    };
  }
  await connectPaymentWebhooks(current, next, input.settings, school.publicId);
  const now = clock.now();
  await db.transaction(async (tx) => {
    await tx
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(JSON.stringify(next)),
        updatedAt: now,
      })
      .where(eq(schema.schools.id, input.schoolId));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "school.payment_settings.updated",
      resourceType: "school",
      resourceId: school.publicId,
      requestId: input.requestId ?? "",
      createdAt: now,
    });
  });
  return {
    ok: true as const,
    value: {
      ...providerSettingsDto(next),
      currencyLocked: await schoolHasPaidPayments(db, input.schoolId),
      trials: paymentProviderOverride?.trials ?? trialCapability(next.provider),
    },
  };
}
