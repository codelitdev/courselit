import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { queueSchoolEmail, renderSchoolEmail } from "./school-emails.js";
import { normalizeCustomHostname, platformSubdomainFromHost } from "./school-host.js";
import { adminOrigin } from "./school-lifecycle.js";
import { schoolOwnerEmail } from "./sso-events.js";
import type { AppDb } from "./types.js";

export type CustomDomainVerificationRecords = {
  cnameTarget: string;
  txtName: string;
  txtValue: string;
  kind: "cname" | "alias";
  txtSatisfied: boolean | null;
  routingSatisfied: boolean | null;
};

export type SchoolHostDto = {
  hostname: string;
  kind: "subdomain" | "custom";
  verificationStatus: "verified" | "unverified";
  verifiedAt: string | null;
  isPrimary: boolean;
  verificationRecords?: CustomDomainVerificationRecords | null;
};

export type CreateSchoolHostResult = {
  host: SchoolHostDto;
  verification: {
    method: "dns_txt";
    name: string;
    value: string;
  };
};

/** DNS lookups used by custom domain verification. Injectable for tests. */
export type DnsResolver = {
  resolveTxt(hostname: string): Promise<string[][]>;
  resolveCname(hostname: string): Promise<string[]>;
  resolve4(hostname: string): Promise<string[]>;
};

const systemDnsResolver: DnsResolver = {
  resolveTxt: (hostname) => dns.resolveTxt(hostname),
  resolveCname: (hostname) => dns.resolveCname(hostname),
  resolve4: (hostname) => dns.resolve4(hostname),
};

export type CustomDomainConfig = {
  cnameTarget: string;
  txtRecordName: string;
  /** Optional anycast A set for apex hosts. Empty means "name resolves". */
  aRecords: string[];
};

function normalizeDnsName(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

export function customDomainConfig(
  env: Record<string, string | undefined> = process.env,
): CustomDomainConfig {
  const platformDomain = normalizeDnsName(env.PLATFORM_SITE_DOMAIN || "localhost");
  return {
    cnameTarget: normalizeDnsName(
      env.CUSTOM_DOMAIN_CNAME_TARGET || `sites.${platformDomain}`,
    ),
    txtRecordName: normalizeDnsName(
      env.CUSTOM_DOMAIN_TXT_RECORD_NAME || "_courselit-verification",
    ),
    aRecords: (env.CUSTOM_DOMAIN_A_RECORDS || "")
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter(Boolean),
  };
}

/** Two labels (`example.com`) is treated as the zone apex. */
function isApexHostname(hostname: string): boolean {
  return hostname.split(".").filter(Boolean).length === 2;
}

function verificationRecords(
  row: typeof schema.schoolHosts.$inferSelect,
  config: CustomDomainConfig,
): CustomDomainVerificationRecords | null {
  if (row.kind !== "custom" || !row.verificationToken) return null;
  return {
    cnameTarget: config.cnameTarget,
    txtName: `${config.txtRecordName}.${row.hostname}`,
    txtValue: row.verificationToken,
    kind: isApexHostname(row.hostname) ? "alias" : "cname",
    txtSatisfied: row.txtSatisfied,
    routingSatisfied: row.routingSatisfied,
  };
}

function toDto(
  row: typeof schema.schoolHosts.$inferSelect,
  config: CustomDomainConfig,
): SchoolHostDto {
  return {
    hostname: row.hostname,
    kind: row.kind,
    verificationStatus: row.verificationStatus,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    isPrimary: row.isPrimary,
    ...(row.kind === "custom"
      ? { verificationRecords: verificationRecords(row, config) }
      : {}),
  };
}

/** Longest CNAME chain followed. Real ones have one to three hops. */
const MAX_CNAME_HOPS = 8;
/** How long all of one domain's lookups may take together. */
const DNS_CHECK_TIMEOUT_MS = 15_000;

/** `resolver`, with every lookup failing once the check has used up its time. */
function withDeadline(resolver: DnsResolver, timeoutMs: number): DnsResolver {
  const deadline = Date.now() + timeoutMs;
  const limited = <T>(lookup: () => Promise<T>): Promise<T> => {
    const left = deadline - Date.now();
    if (left <= 0) return Promise.reject(new Error("dns_check_timeout"));
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("dns_check_timeout")), left);
    });
    return Promise.race([lookup(), timeout]).finally(() => clearTimeout(timer));
  };
  return {
    resolveTxt: (hostname) => limited(() => resolver.resolveTxt(hostname)),
    resolveCname: (hostname) => limited(() => resolver.resolveCname(hostname)),
    resolve4: (hostname) => limited(() => resolver.resolve4(hostname)),
  };
}

/** The TXT ownership record must contain the issued token. */
async function verifyTxtRecord(
  resolver: DnsResolver,
  hostname: string,
  token: string,
  recordName: string,
): Promise<boolean> {
  try {
    const records = await resolver.resolveTxt(`${recordName}.${hostname}`);
    return records.some((chunks) => chunks.join("").trim() === token);
  } catch {
    return false;
  }
}

async function cnameChainIncludes(
  resolver: DnsResolver,
  hostname: string,
  target: string,
): Promise<boolean> {
  const seen = new Set<string>();
  let current = hostname;
  while (!seen.has(current) && seen.size < MAX_CNAME_HOPS) {
    seen.add(current);
    let records: string[];
    try {
      records = await resolver.resolveCname(current);
    } catch {
      return false;
    }
    const next = records.map(normalizeDnsName);
    if (next.includes(target)) return true;
    if (next.length === 0) return false;
    current = next[0]!;
  }
  return false;
}

/** Non-apex hosts must CNAME (possibly via a chain) to the target. Apex hosts
 * may use CNAME flattening; otherwise their A records must resolve and, when
 * configured, match `CUSTOM_DOMAIN_A_RECORDS`. */
async function verifyRouting(
  resolver: DnsResolver,
  hostname: string,
  config: CustomDomainConfig,
): Promise<boolean> {
  if (await cnameChainIncludes(resolver, hostname, config.cnameTarget)) return true;
  if (!isApexHostname(hostname)) return false;
  let addresses: string[];
  try {
    addresses = (await resolver.resolve4(hostname)).slice().sort();
  } catch {
    return false;
  }
  if (addresses.length === 0) return false;
  const required = config.aRecords.slice().sort();
  if (required.length === 0) return true;
  return (
    required.length === addresses.length &&
    required.every((ip, index) => ip === addresses[index])
  );
}

export async function listSchoolHosts(
  db: AppDb,
  schoolId: string,
  config: CustomDomainConfig = customDomainConfig(),
): Promise<SchoolHostDto[]> {
  const rows = await db
    .select()
    .from(schema.schoolHosts)
    .where(eq(schema.schoolHosts.schoolId, schoolId));
  return rows.map((row) => toDto(row, config));
}

const hostnameTaken = () => ({
  ok: false as const,
  error: createPlatformError("conflict", {
    safeDetails: { reason: "hostname_taken" },
  }),
});

/** Another school's verified claim on a hostname. Claims waiting for
 * verification don't count: whoever controls the DNS verifies first. */
async function verifiedElsewhere(db: AppDb, hostname: string, schoolId: string) {
  const [row] = await db
    .select({ id: schema.schoolHosts.id, status: schema.schools.status })
    .from(schema.schoolHosts)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolHosts.schoolId))
    .where(
      and(
        eq(schema.schoolHosts.hostname, hostname),
        eq(schema.schoolHosts.verificationStatus, "verified"),
        ne(schema.schoolHosts.schoolId, schoolId),
      ),
    )
    .limit(1);
  return row ? { id: row.id, schoolDeleted: row.status === "deleted" } : null;
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return candidate?.code === "23505" || candidate?.cause?.code === "23505";
}

/**
 * An address the platform itself answers on: a school's own subdomain, or the
 * admin's and the API's hosts. None can be a school's custom domain.
 */
function isPlatformHostname(hostname: string): boolean {
  if (platformSubdomainFromHost(hostname)) return true;
  return [process.env.WEB_ORIGIN, process.env.PUBLIC_API_URL].some(
    (url) => url && URL.canParse(url) && new URL(url).hostname === hostname,
  );
}

/** A school has at most one custom domain. Attaching issues a TXT token the
 * owner publishes in DNS before verification. */
export async function createSchoolCustomHost(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    hostname: string;
    requestId: string;
  },
  clock: Clock,
  config: CustomDomainConfig = customDomainConfig(),
): Promise<
  { ok: true; value: CreateSchoolHostResult } | { ok: false; error: PlatformError }
> {
  const hostname = normalizeCustomHostname(input.hostname);
  if (!hostname) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }

  if (isPlatformHostname(hostname)) {
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "platform_domain" },
      }),
    };
  }

  const claimed = await verifiedElsewhere(db, hostname, input.schoolId);
  if (claimed && !claimed.schoolDeleted) return hostnameTaken();

  const [currentCustom] = await db
    .select()
    .from(schema.schoolHosts)
    .where(
      and(
        eq(schema.schoolHosts.schoolId, input.schoolId),
        eq(schema.schoolHosts.kind, "custom"),
      ),
    )
    .limit(1);
  if (currentCustom && currentCustom.hostname !== hostname) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "custom_domain_already_attached" },
      }),
    };
  }

  const now = clock.now();
  const row = await db.transaction(async (tx) => {
    let host = currentCustom;
    if (!host) {
      [host] = await tx
        .insert(schema.schoolHosts)
        .values({
          id: uuidv7(clock),
          schoolId: input.schoolId,
          hostname,
          kind: "custom",
          verificationStatus: "unverified",
          verificationToken: randomBytes(16).toString("hex"),
          txtSatisfied: null,
          routingSatisfied: null,
          verifiedAt: null,
          isPrimary: false,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      // A new domain takes over from the default subdomain once it is verified.
      await tx
        .update(schema.schools)
        .set({ redirectDefaultDomain: true, updatedAt: now })
        .where(eq(schema.schools.id, input.schoolId));
    } else if (!host.verificationToken) {
      [host] = await tx
        .update(schema.schoolHosts)
        .set({ verificationToken: randomBytes(16).toString("hex"), updatedAt: now })
        .where(eq(schema.schoolHosts.id, host.id))
        .returning();
    }
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "school.host_added",
      resourceType: "school_host",
      resourceId: hostname,
      requestId: input.requestId,
      createdAt: now,
    });
    return host!;
  });

  const records = verificationRecords(row, config)!;
  return {
    ok: true,
    value: {
      host: toDto(row, config),
      verification: {
        method: "dns_txt",
        name: records.txtName,
        value: records.txtValue,
      },
    },
  };
}

/** Checks the TXT ownership record and DNS routing. A failed re-check marks
 * a previously verified domain unverified so it stops serving the school. */
export async function verifySchoolCustomHost(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    hostname: string;
    requestId: string;
  },
  clock: Clock,
  options: { config?: CustomDomainConfig; resolver?: DnsResolver } = {},
): Promise<{ ok: true; value: SchoolHostDto } | { ok: false; error: PlatformError }> {
  const config = options.config ?? customDomainConfig();
  const resolver = withDeadline(
    options.resolver ?? systemDnsResolver,
    DNS_CHECK_TIMEOUT_MS,
  );
  const hostname = normalizeCustomHostname(input.hostname);
  if (!hostname) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const [row] = await db
    .select()
    .from(schema.schoolHosts)
    .where(
      and(
        eq(schema.schoolHosts.schoolId, input.schoolId),
        eq(schema.schoolHosts.hostname, hostname),
        eq(schema.schoolHosts.kind, "custom"),
      ),
    )
    .limit(1);
  if (!row?.verificationToken) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  const txtSatisfied = await verifyTxtRecord(
    resolver,
    hostname,
    row.verificationToken,
    config.txtRecordName,
  );
  const routingSatisfied = await verifyRouting(resolver, hostname, config);
  const verified = txtSatisfied && routingSatisfied;
  const now = clock.now();
  const other = verified
    ? await verifiedElsewhere(db, hostname, input.schoolId)
    : null;
  if (other && !other.schoolDeleted) return hostnameTaken();

  const save = () => db.transaction(async (tx) => {
    // A deleted school no longer serves the domain, so it gives it up.
    if (other) {
      await tx
        .update(schema.schoolHosts)
        .set({ verificationStatus: "unverified", verifiedAt: null, updatedAt: now })
        .where(eq(schema.schoolHosts.id, other.id));
    }
    const [next] = await tx
      .update(schema.schoolHosts)
      .set({
        verificationStatus: verified ? "verified" : "unverified",
        verifiedAt: verified ? now : null,
        txtSatisfied,
        routingSatisfied,
        ...(verified ? { consecutiveCheckFailures: 0, lastCheckedAt: now } : {}),
        updatedAt: now,
      })
      .where(eq(schema.schoolHosts.id, row.id))
      .returning();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: verified ? "school.host_verified" : "school.host_verification_failed",
      resourceType: "school_host",
      resourceId: hostname,
      requestId: input.requestId,
      createdAt: now,
    });
    return next!;
  });
  try {
    return { ok: true, value: toDto(await save(), config) };
  } catch (error) {
    // Another school verified the same hostname at the same moment.
    if (isUniqueViolation(error)) return hostnameTaken();
    throw error;
  }
}

/** Verified domains are checked about once a week. */
const HOST_RECHECK_INTERVAL_MS = 6.5 * 24 * 60 * 60 * 1000;
/** Failed checks in a row before the owner is told, and before the domain
 * stops serving the school: about two weeks to act on the email. */
export const HOST_FAILURES_BEFORE_NOTICE = 2;
export const HOST_FAILURES_BEFORE_UNVERIFIED = 4;

async function addressesOf(resolver: DnsResolver, hostname: string): Promise<string[]> {
  try {
    return await resolver.resolve4(hostname);
  } catch {
    return [];
  }
}

/**
 * Whether a verified domain still belongs to its school. Either record is
 * enough: many owners removed the TXT record once the domain was connected,
 * and one that still points here still serves this school. Unlike the first
 * verification, an apex must point at this server, not merely resolve.
 */
async function hostStillConnected(
  resolver: DnsResolver,
  row: typeof schema.schoolHosts.$inferSelect,
  config: CustomDomainConfig,
  platformAddresses: ReadonlySet<string>,
): Promise<boolean> {
  if (
    row.verificationToken &&
    (await verifyTxtRecord(
      resolver,
      row.hostname,
      row.verificationToken,
      config.txtRecordName,
    ))
  ) {
    return true;
  }
  if (await cnameChainIncludes(resolver, row.hostname, config.cnameTarget)) return true;
  return (await addressesOf(resolver, row.hostname)).some((ip) =>
    platformAddresses.has(ip),
  );
}

async function notifyHostOwner(
  db: AppDb,
  row: typeof schema.schoolHosts.$inferSelect,
  config: CustomDomainConfig,
  input: { subject: string; lead: string; idempotencyKey: string },
  clock: Clock,
): Promise<void> {
  const [school] = await db
    .select({ name: schema.schools.name })
    .from(schema.schools)
    .where(eq(schema.schools.id, row.schoolId))
    .limit(1);
  const to = await schoolOwnerEmail(db, row.schoolId);
  if (!school || !to) return;
  await queueSchoolEmail(
    db,
    row.schoolId,
    {
      to,
      subject: input.subject,
      ...renderSchoolEmail({
        schoolName: school.name,
        paragraphs: [
          input.lead,
          `Add these records at your domain provider and keep them in place: a CNAME record for ${row.hostname} with the value ${config.cnameTarget}, and a TXT record for ${config.txtRecordName}.${row.hostname} with the value ${row.verificationToken}.`,
          "Your default domain keeps working either way.",
        ],
        footer: {
          text: "You're receiving this because you own this school.",
          link: { label: "Review domain settings", url: `${adminOrigin()}/website/settings?tab=domain` },
        },
      }),
      idempotencyKey: input.idempotencyKey,
    },
    clock,
    "staff",
  );
}

/**
 * The weekly check of connected custom domains, so a domain that moved to
 * someone else stops standing for the school. One failed check changes
 * nothing; the owner gets an email with the records to add well before the
 * domain is disconnected. Each domain is checked at most about once a week,
 * so running this more often never inflates the count.
 */
export async function recheckCustomDomains(
  db: AppDb,
  clock: Clock,
  options: { config?: CustomDomainConfig; resolver?: DnsResolver } = {},
): Promise<{ checked: number; notified: number; unverified: number }> {
  const result = { checked: 0, notified: 0, unverified: 0 };
  const config = options.config ?? customDomainConfig();
  const base = options.resolver ?? systemDnsResolver;
  const now = clock.now();
  const due = await db
    .select({ host: schema.schoolHosts })
    .from(schema.schoolHosts)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolHosts.schoolId))
    .where(
      and(
        eq(schema.schoolHosts.kind, "custom"),
        eq(schema.schoolHosts.verificationStatus, "verified"),
        ne(schema.schools.status, "deleted"),
        or(
          isNull(schema.schoolHosts.lastCheckedAt),
          lt(
            schema.schoolHosts.lastCheckedAt,
            new Date(now.getTime() - HOST_RECHECK_INTERVAL_MS),
          ),
        ),
      ),
    );
  if (due.length === 0) return result;
  // Every connected domain leads to this name. When it can't be looked up, the
  // problem is DNS on this server, which says nothing about the domains.
  const platformAddresses = new Set(
    await addressesOf(withDeadline(base, DNS_CHECK_TIMEOUT_MS), config.cnameTarget),
  );
  if (platformAddresses.size === 0) return result;
  for (const address of config.aRecords) platformAddresses.add(address);

  for (const { host } of due) {
    const connected = await hostStillConnected(
      withDeadline(base, DNS_CHECK_TIMEOUT_MS),
      host,
      config,
      platformAddresses,
    );
    result.checked += 1;
    const failures = connected ? 0 : host.consecutiveCheckFailures + 1;
    const lapsed = failures >= HOST_FAILURES_BEFORE_UNVERIFIED;
    const [updated] = await db
      .update(schema.schoolHosts)
      .set({
        consecutiveCheckFailures: failures,
        lastCheckedAt: now,
        // Domains connected before tokens existed need one to show the owner.
        verificationToken: host.verificationToken ?? randomBytes(16).toString("hex"),
        ...(lapsed
          ? {
              verificationStatus: "unverified" as const,
              verifiedAt: null,
              txtSatisfied: false,
              routingSatisfied: false,
              consecutiveCheckFailures: 0,
              updatedAt: now,
            }
          : {}),
      })
      .where(
        and(
          eq(schema.schoolHosts.id, host.id),
          eq(schema.schoolHosts.verificationStatus, "verified"),
          // Checked by hand or by another worker in the meantime: leave it.
          eq(schema.schoolHosts.consecutiveCheckFailures, host.consecutiveCheckFailures),
          host.lastCheckedAt
            ? eq(schema.schoolHosts.lastCheckedAt, host.lastCheckedAt)
            : isNull(schema.schoolHosts.lastCheckedAt),
        ),
      )
      .returning();
    if (!updated || connected) continue;
    if (lapsed) {
      result.unverified += 1;
      await db.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: host.schoolId,
        actorId: "system",
        action: "school.host_verification_failed",
        resourceType: "school_host",
        resourceId: host.hostname,
        requestId: "",
        createdAt: now,
      });
      await notifyHostOwner(
        db,
        updated,
        config,
        {
          subject: `${host.hostname} is no longer connected to your school`,
          lead: `We couldn't find the DNS records of ${host.hostname} for several weeks, so it no longer opens your school's website. To connect it again, add the records, then select Check DNS in your domain settings.`,
          idempotencyKey: `custom-domain-lapsed:${host.id}:${now.getTime()}`,
        },
        clock,
      );
    } else if (failures === HOST_FAILURES_BEFORE_NOTICE) {
      result.notified += 1;
      await notifyHostOwner(
        db,
        updated,
        config,
        {
          subject: `Check the DNS records of ${host.hostname}`,
          lead: `We can't find the DNS records that connect ${host.hostname} to your school. If they are still missing in about two weeks, the domain will stop opening your school's website.`,
          idempotencyKey: `custom-domain-notice:${host.id}:${now.getTime()}`,
        },
        clock,
      );
    }
  }
  return result;
}

export async function deleteSchoolCustomHost(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    hostname: string;
    requestId: string;
  },
  clock: Clock,
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  const hostname =
    normalizeCustomHostname(input.hostname) ?? input.hostname.trim().toLowerCase();
  const [row] = await db
    .select()
    .from(schema.schoolHosts)
    .where(
      and(
        eq(schema.schoolHosts.schoolId, input.schoolId),
        eq(schema.schoolHosts.hostname, hostname),
      ),
    )
    .limit(1);
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  if (row.kind !== "custom" || row.isPrimary) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "primary_host_cannot_be_removed" },
      }),
    };
  }

  const now = clock.now();
  await db.transaction(async (tx) => {
    await tx.delete(schema.schoolHosts).where(eq(schema.schoolHosts.id, row.id));
    // Without a custom domain there is nowhere to redirect to.
    await tx
      .update(schema.schools)
      .set({ redirectDefaultDomain: false, updatedAt: now })
      .where(
        and(
          eq(schema.schools.id, input.schoolId),
          eq(schema.schools.redirectDefaultDomain, true),
        ),
      );
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "school.host_removed",
      resourceType: "school_host",
      resourceId: hostname,
      requestId: input.requestId,
      createdAt: now,
    });
  });
  return { ok: true };
}
