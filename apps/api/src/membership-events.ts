import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, desc, eq, ne } from "drizzle-orm";
import { queueCommunityWelcomeEmail } from "./community-welcome.js";
import { queueSendLitContactSync } from "./contacts.js";
import * as schema from "./db/schema/index.js";
import type {
  LearnerMembershipRow,
  LearnerMembershipStatus,
} from "./learner-memberships.js";
import { MailEventName } from "./mail-triggers.js";
import { defaultStorefrontHost, storefrontOriginForHost } from "./schools.js";
import type { AppDb } from "./types.js";

export type TrackSendLitEventPayload = {
  schoolAccountId: string;
  eventName: MailEventName;
  properties: Record<string, unknown>;
  occurredAt: string;
};

/**
 * The school's storefront origin, as used in email: its verified primary
 * custom host, or its platform subdomain. Mail goes out under CourseLit's
 * reputation, so it links to a custom domain only once the school is known to
 * be on a paid plan (or self-hosted). A trial's mail links to its platform
 * subdomain (docs/wip/plan-limits.md, S31).
 */
export async function schoolSiteUrl(
  db: AppDb,
  schoolId: string,
): Promise<string | null> {
  const [plan] = await db
    .select({ lastPlan: schema.schools.lastPlan })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const kind = (plan?.lastPlan as { kind?: string } | null)?.kind;
  const customDomainAllowed =
    process.env.BILLING_MODE === "oss" || kind === "paid" || kind === "oss";
  const [customHost] = !customDomainAllowed
    ? []
    : await db
        .select({ hostname: schema.schoolHosts.hostname })
        .from(schema.schoolHosts)
        .where(
          and(
            eq(schema.schoolHosts.schoolId, schoolId),
            eq(schema.schoolHosts.kind, "custom"),
            eq(schema.schoolHosts.verificationStatus, "verified"),
          ),
        )
        .orderBy(desc(schema.schoolHosts.isPrimary))
        .limit(1);
  if (customHost) return storefrontOriginForHost(customHost.hostname);
  const [school] = await db
    .select({ subdomain: schema.schools.subdomain })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!school) return null;
  return storefrontOriginForHost(
    defaultStorefrontHost(school.subdomain) ?? `${school.subdomain}.courselit.app`,
  );
}

async function queueSendLitEvent(
  db: AppDb,
  input: { schoolId: string; payload: TrackSendLitEventPayload; clock: Clock },
): Promise<void> {
  const now = input.clock.now();
  await db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(input.clock),
    schoolId: input.schoolId,
    provider: "sendlit",
    type: "track_sendlit_event",
    payload: input.payload,
    status: "pending",
    attempts: 0,
    revision: 1,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

async function productEventProperties(
  db: AppDb,
  schoolId: string,
  productPublicId: string,
): Promise<Record<string, unknown> | null> {
  const [product] = await db
    .select({
      publicId: schema.products.publicId,
      title: schema.products.title,
      kind: schema.products.kind,
    })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, schoolId),
        eq(schema.products.publicId, productPublicId),
      ),
    )
    .limit(1);
  if (!product) return null;
  const siteUrl = await schoolSiteUrl(db, schoolId);
  return {
    productId: product.publicId,
    productTitle: product.title,
    productType: product.kind,
    ...(siteUrl
      ? {
          // Courses and downloads share one page, which has the download button.
          productUrl: `${siteUrl}/dashboard/courses/${product.publicId}`,
        }
      : {}),
  };
}

async function communityEventProperties(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
): Promise<Record<string, unknown> | null> {
  const [community] = await db
    .select({ publicId: schema.communities.publicId, name: schema.communities.name })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        eq(schema.communities.publicId, communityPublicId),
      ),
    )
    .limit(1);
  if (!community) return null;
  const siteUrl = await schoolSiteUrl(db, schoolId);
  return {
    communityId: community.publicId,
    communityName: community.name,
    ...(siteUrl
      ? { communityUrl: `${siteUrl}/communities/${community.publicId}` }
      : {}),
  };
}

async function hasMailingIntegration(db: AppDb, schoolId: string): Promise<boolean> {
  const [integration] = await db
    .select({ id: schema.schoolIntegrations.id })
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    )
    .limit(1);
  return Boolean(integration);
}

/**
 * Refreshes the member's contact when a status change starts or ends access, so
 * the "product" and "community" contact filters match them at once instead of
 * after their next sign-in (#1292). `queueMembershipEvents` does this too; call
 * it directly after a status write that sends no events.
 */
export async function queueMembershipContactSync(
  db: AppDb,
  input: {
    membership: Pick<LearnerMembershipRow, "schoolId" | "schoolAccountId">;
    previousStatus: LearnerMembershipStatus | string | null | undefined;
    nextStatus: LearnerMembershipStatus | string;
    clock: Clock;
  },
): Promise<void> {
  if ((input.previousStatus === "active") === (input.nextStatus === "active")) return;
  if (!input.membership.schoolAccountId) return;
  // Without a mailing integration there is no contact to refresh yet.
  if (!(await hasMailingIntegration(db, input.membership.schoolId))) return;
  await queueSendLitContactSync(db, {
    schoolId: input.membership.schoolId,
    schoolAccountId: input.membership.schoolAccountId,
    reason: "membership_changed",
    clock: input.clock,
  });
}

/** Whether the learner also has active access through another membership. */
async function hasOtherActiveMembership(
  db: AppDb,
  membership: Pick<
    LearnerMembershipRow,
    "id" | "schoolId" | "schoolAccountId" | "entityType" | "entityId"
  >,
): Promise<boolean> {
  const [other] = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, membership.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, membership.schoolAccountId),
        eq(schema.learnerMemberships.entityType, membership.entityType),
        eq(schema.learnerMemberships.entityId, membership.entityId),
        eq(schema.learnerMemberships.status, "active"),
        ne(schema.learnerMemberships.id, membership.id),
      ),
    )
    .limit(1);
  return Boolean(other);
}

/**
 * Reports a membership status change to the school's mailing service so
 * sequences triggered by "product purchased", "community joined" and
 * "community left" can enroll the learner. Call it after every write that
 * changes a membership's status; transitions that don't start or end
 * access are ignored.
 */
export async function queueMembershipEvents(
  db: AppDb,
  input: {
    membership: Pick<
      LearnerMembershipRow,
      | "id"
      | "schoolId"
      | "schoolAccountId"
      | "entityType"
      | "entityId"
      | "isIncludedInPlan"
    >;
    previousStatus: LearnerMembershipStatus | string | null | undefined;
    nextStatus: LearnerMembershipStatus | string;
    clock: Clock;
    /**
     * Don't email the community's welcome message: the caller delivers it
     * another way (an invited member gets it in the invite email).
     */
    skipWelcomeEmail?: boolean;
  },
): Promise<void> {
  const { membership, previousStatus, nextStatus } = input;
  const wasActive = previousStatus === "active";
  const isActive = nextStatus === "active";
  if (wasActive === isActive || !membership.schoolAccountId) return;

  await queueMembershipContactSync(db, input);

  // The community's welcome email goes out whether or not the school has a
  // mailing integration: it is the school's own mail, sent by the platform.
  if (membership.entityType === "community" && isActive && !input.skipWelcomeEmail) {
    await queueCommunityWelcomeEmail(db, membership, input.clock);
  }

  // Schools without a mailing integration have nowhere to send events.
  if (!(await hasMailingIntegration(db, membership.schoolId))) return;

  let eventName: MailEventName | null = null;
  let properties: Record<string, unknown> | null = null;
  if (membership.entityType === "product" && isActive) {
    // They already had it another way, so its sequences don't start again.
    if (await hasOtherActiveMembership(db, membership)) return;
    eventName = MailEventName.PRODUCT_PURCHASED;
    properties = await productEventProperties(
      db,
      membership.schoolId,
      membership.entityId,
    );
    if (properties) properties.includedInPlan = membership.isIncludedInPlan;
  } else if (membership.entityType === "community" && !membership.isIncludedInPlan) {
    eventName = isActive
      ? MailEventName.COMMUNITY_JOINED
      : MailEventName.COMMUNITY_LEFT;
    properties = await communityEventProperties(
      db,
      membership.schoolId,
      membership.entityId,
    );
  }
  if (!eventName || !properties) return;

  await queueSendLitEvent(db, {
    schoolId: membership.schoolId,
    clock: input.clock,
    payload: {
      schoolAccountId: membership.schoolAccountId,
      eventName,
      properties,
      occurredAt: input.clock.now().toISOString(),
    },
  });
}
