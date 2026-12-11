import { pointsForEventRsvp } from "./community-gamification.js";
import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import {
  buildEventIcs,
  EVENT_MAX_DURATION_MS,
  type EventAudience,
  type EventRsvpResponse,
  type EventStatus,
  eventDescriptionText,
  eventIcsFileName,
  eventJoinOpensAt,
  formatEventTime,
  googleCalendarUrl,
  isEventJoinWindowOpen,
} from "@courselit/api-contract";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  canAttendEvent,
  canManageEventAudience,
  type EventAccessFacts,
  type EventAudienceRule,
  manageableEventAudiences,
  schoolCommunityPublicId,
  viewerEventAccessFacts,
} from "./event-access.js";
import { schoolSiteUrl } from "./membership-events.js";
import type { CourseLitPermission } from "./permissions.js";
import { queueNotificationFanout } from "./notification-fanout.js";
import { queueSchoolEmails } from "./school-email-batch.js";
import { renderSchoolEmail } from "./school-emails.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };
type EventRow = typeof schema.events.$inferSelect;

export type EventDto = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  joinUrl: string | null;
  recordingUrl: string | null;
  status: EventStatus;
  audience: EventAudience;
  productId: string | null;
  communityPlanIds: string[];
  rsvpCounts: { going: number; notGoing: number };
  publishedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LearnerEventDto = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  status: "published" | "cancelled";
  audience: EventAudience;
  product: { id: string; title: string } | null;
  joinUrl: string | null;
  joinOpensAt: string;
  signInToJoin: boolean;
  recordingUrl: string | null;
  signInToWatch: boolean;
  rsvp: EventRsvpResponse | null;
  canRsvp: boolean;
  googleCalendarUrl: string;
};

export type EventInput = {
  title?: string;
  description?: string;
  startsAt?: string;
  endsAt?: string;
  timeZone?: string;
  joinUrl?: string | null;
  recordingUrl?: string | null;
  audience?: EventAudience;
  productId?: string | null;
  communityPlanIds?: string[];
};

/**
 * Who is looking at events on the learner site: a signed-in learner of the
 * school, or a visitor (`schoolAccountId` null).
 */
export type EventViewer = {
  schoolId: string;
  schoolAccountId: string | null;
  authenticationMethod: SignInMethod | null;
};

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

function forbidden(): Result<never> {
  return { ok: false, error: createPlatformError("forbidden") };
}

function invalid(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

/** A page position: the last event's start (or answer time) and id. */
function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const date = new Date(at ?? "");
  if (!id || Number.isNaN(date.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return { at: date, id };
}

/**
 * Checks an event's times: the end after the start, and no longer than the
 * longest event allowed.
 */
export function validateEventTimes(startsAt: Date, endsAt: Date): string | null {
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
    return "invalid_time";
  }
  if (endsAt.getTime() <= startsAt.getTime()) return "ends_before_start";
  if (endsAt.getTime() - startsAt.getTime() > EVENT_MAX_DURATION_MS) return "too_long";
  return null;
}

async function loadEvent(db: AppDb, schoolId: string, publicId: string) {
  const [row] = await db
    .select()
    .from(schema.events)
    .where(
      and(eq(schema.events.schoolId, schoolId), eq(schema.events.publicId, publicId)),
    )
    .limit(1);
  return row ?? null;
}

/** Product public ids and titles, and community plan public ids, for some events. */
async function loadEventLinks(db: AppDb, rows: readonly EventRow[]) {
  const productIds = [
    ...new Set(rows.flatMap((row) => (row.productId ? [row.productId] : []))),
  ];
  const eventIds = rows.map((row) => row.id);
  const [products, plans] = await Promise.all([
    productIds.length === 0
      ? []
      : db
          .select({
            id: schema.products.id,
            publicId: schema.products.publicId,
            title: schema.products.title,
          })
          .from(schema.products)
          .where(inArray(schema.products.id, productIds)),
    eventIds.length === 0
      ? []
      : db
          .select({
            eventId: schema.eventPlans.eventId,
            publicId: schema.storefrontPlans.publicId,
          })
          .from(schema.eventPlans)
          .innerJoin(
            schema.storefrontPlans,
            eq(schema.storefrontPlans.id, schema.eventPlans.paymentPlanId),
          )
          .where(inArray(schema.eventPlans.eventId, eventIds)),
  ]);
  const productById = new Map(products.map((row) => [row.id, row]));
  const plansByEvent = new Map<string, string[]>();
  for (const plan of plans) {
    const list = plansByEvent.get(plan.eventId) ?? [];
    list.push(plan.publicId);
    plansByEvent.set(plan.eventId, list);
  }
  return {
    product: (row: EventRow) =>
      row.productId ? (productById.get(row.productId) ?? null) : null,
    planIds: (row: EventRow) => plansByEvent.get(row.id) ?? [],
  };
}

function audienceRule(
  row: EventRow,
  links: Awaited<ReturnType<typeof loadEventLinks>>,
): EventAudienceRule {
  return {
    audience: row.audience,
    productPublicId: links.product(row)?.publicId ?? null,
    planPublicIds: links.planIds(row),
  };
}

async function rsvpCounts(db: AppDb, eventIds: readonly string[]) {
  const counts = new Map<string, { going: number; notGoing: number }>();
  if (eventIds.length === 0) return counts;
  const rows = await db
    .select({
      eventId: schema.eventRsvps.eventId,
      response: schema.eventRsvps.response,
      total: count(),
    })
    .from(schema.eventRsvps)
    .where(inArray(schema.eventRsvps.eventId, [...eventIds]))
    .groupBy(schema.eventRsvps.eventId, schema.eventRsvps.response);
  for (const row of rows) {
    const entry = counts.get(row.eventId) ?? { going: 0, notGoing: 0 };
    if (row.response === "going") entry.going = Number(row.total);
    else entry.notGoing = Number(row.total);
    counts.set(row.eventId, entry);
  }
  return counts;
}

async function toAdminDtos(db: AppDb, rows: readonly EventRow[]): Promise<EventDto[]> {
  const [links, counts] = await Promise.all([
    loadEventLinks(db, rows),
    rsvpCounts(
      db,
      rows.map((row) => row.id),
    ),
  ]);
  return rows.map((row) => ({
    id: row.publicId,
    title: row.title,
    description: row.description,
    startsAt: serializeDate(row.startsAt),
    endsAt: serializeDate(row.endsAt),
    timeZone: row.timeZone,
    joinUrl: row.joinUrl,
    recordingUrl: row.recordingUrl,
    status: row.status,
    audience: row.audience,
    productId: links.product(row)?.publicId ?? null,
    communityPlanIds: links.planIds(row),
    rsvpCounts: counts.get(row.id) ?? { going: 0, notGoing: 0 },
    publishedAt: row.publishedAt ? serializeDate(row.publishedAt) : null,
    cancelledAt: row.cancelledAt ? serializeDate(row.cancelledAt) : null,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  }));
}

async function audit(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  action: string,
  eventPublicId: string,
  clock: Clock,
) {
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId,
    actorId: context.principalId,
    action,
    resourceType: "event",
    resourceId: eventPublicId,
    requestId: context.requestId,
    createdAt: clock.now(),
  });
}

/**
 * Resolves who an event is for into its stored form: the product's internal
 * id, and the community plans' internal ids.
 */
async function resolveAudience(
  db: AppDb,
  schoolId: string,
  input: {
    audience: EventAudience;
    productId: string | null;
    communityPlanIds: string[];
  },
): Promise<Result<{ productId: string | null; planIds: string[] }>> {
  if (input.audience === "product") {
    if (!input.productId) return invalid("product_required");
    const [product] = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.schoolId, schoolId),
          eq(schema.products.publicId, input.productId),
        ),
      )
      .limit(1);
    if (!product) return invalid("invalid_product");
    return { ok: true, value: { productId: product.id, planIds: [] } };
  }
  if (input.audience === "public")
    return { ok: true, value: { productId: null, planIds: [] } };
  const communityPublicId = await schoolCommunityPublicId(db, schoolId);
  if (!communityPublicId) return invalid("community_required");
  const wanted = [...new Set(input.communityPlanIds)];
  if (wanted.length === 0) return { ok: true, value: { productId: null, planIds: [] } };
  const plans = await db
    .select({ id: schema.storefrontPlans.id })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, communityPublicId),
        inArray(schema.storefrontPlans.publicId, wanted),
      ),
    );
  if (plans.length !== wanted.length) return invalid("invalid_community_plan");
  return {
    ok: true,
    value: { productId: null, planIds: plans.map((plan) => plan.id) },
  };
}

async function replaceEventPlans(
  db: AppDb,
  schoolId: string,
  eventId: string,
  planIds: readonly string[],
  clock: Clock,
) {
  await db.delete(schema.eventPlans).where(eq(schema.eventPlans.eventId, eventId));
  for (const paymentPlanId of planIds) {
    await db
      .insert(schema.eventPlans)
      .values({ id: uuidv7(clock), schoolId, eventId, paymentPlanId });
  }
}

export async function listAdminEvents(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  query: {
    status?: EventStatus;
    when?: "upcoming" | "past";
    productId?: string;
    cursor?: string;
    limit: number;
  },
  clock: Clock,
): Promise<Result<{ items: EventDto[]; nextCursor: string | null }>> {
  const audiences = manageableEventAudiences(context.permissions, "read");
  if (audiences.length === 0) return forbidden();
  const now = clock.now();
  const conditions: SQL[] = [
    eq(schema.events.schoolId, schoolId),
    inArray(schema.events.audience, audiences),
  ];
  if (query.status) conditions.push(eq(schema.events.status, query.status));
  if (query.when === "upcoming") conditions.push(gt(schema.events.endsAt, now));
  if (query.when === "past") conditions.push(lte(schema.events.endsAt, now));
  if (query.productId) {
    const [product] = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.schoolId, schoolId),
          eq(schema.products.publicId, query.productId),
        ),
      )
      .limit(1);
    if (!product) return { ok: true, value: { items: [], nextCursor: null } };
    conditions.push(eq(schema.events.productId, product.id));
  }
  const ascending = query.when === "upcoming";
  const page = await pageOfEvents(db, conditions, ascending, query.cursor, query.limit);
  if (!page.ok) return page;
  return {
    ok: true,
    value: {
      items: await toAdminDtos(db, page.value.rows),
      nextCursor: page.value.nextCursor,
    },
  };
}

async function pageOfEvents(
  db: AppDb,
  conditions: SQL[],
  ascending: boolean,
  cursor: string | undefined,
  limit: number,
): Promise<Result<{ rows: EventRow[]; nextCursor: string | null }>> {
  const where = [...conditions];
  if (cursor) {
    const after = decodeCursor(cursor);
    if (!after) return invalid("invalid_cursor");
    const beyond = ascending ? gt : lt;
    where.push(
      or(
        beyond(schema.events.startsAt, after.at),
        and(eq(schema.events.startsAt, after.at), beyond(schema.events.id, after.id)),
      )!,
    );
  }
  const order = ascending ? asc : desc;
  const rows = await db
    .select()
    .from(schema.events)
    .where(and(...where))
    .orderBy(order(schema.events.startsAt), order(schema.events.id))
    .limit(limit + 1);
  const pageRows = rows.slice(0, limit);
  const last = pageRows[pageRows.length - 1];
  return {
    ok: true,
    value: {
      rows: pageRows,
      nextCursor:
        rows.length > limit && last ? encodeCursor(last.startsAt, last.id) : null,
    },
  };
}

export async function getAdminEvent(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  eventPublicId: string,
): Promise<Result<EventDto>> {
  const row = await loadEvent(db, schoolId, eventPublicId);
  if (!row || !canManageEventAudience(context.permissions, row.audience, "read")) {
    return row ? forbidden() : notFound();
  }
  const [dto] = await toAdminDtos(db, [row]);
  return { ok: true, value: dto! };
}

export async function createEvent(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  input: EventInput & {
    title: string;
    startsAt: string;
    endsAt: string;
    timeZone: string;
    audience: EventAudience;
  },
  clock: Clock,
): Promise<Result<EventDto>> {
  if (!canManageEventAudience(context.permissions, input.audience, "write"))
    return forbidden();
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(input.endsAt);
  const timeProblem = validateEventTimes(startsAt, endsAt);
  if (timeProblem) return invalid(timeProblem);
  return db.transaction(async (tx) => {
    const audience = await resolveAudience(tx, schoolId, {
      audience: input.audience,
      productId: input.productId ?? null,
      communityPlanIds:
        input.audience === "community" ? (input.communityPlanIds ?? []) : [],
    });
    if (!audience.ok) return audience;
    const now = clock.now();
    const row: EventRow = {
      id: uuidv7(clock),
      publicId: createPublicId("evt", clock),
      schoolId,
      title: input.title.trim(),
      description: input.description ?? "",
      startsAt,
      endsAt,
      timeZone: input.timeZone,
      joinUrl: input.joinUrl ?? null,
      recordingUrl: input.recordingUrl ?? null,
      status: "draft",
      audience: input.audience,
      productId: audience.value.productId,
      createdBy: context.principalId,
      publishedAt: null,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await tx.insert(schema.events).values(row);
    await replaceEventPlans(tx, schoolId, row.id, audience.value.planIds, clock);
    await audit(tx, context, schoolId, "event.created", row.publicId, clock);
    const [dto] = await toAdminDtos(tx, [row]);
    return { ok: true, value: dto! };
  });
}

export async function updateEvent(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  eventPublicId: string,
  input: EventInput,
  clock: Clock,
): Promise<Result<EventDto>> {
  return db.transaction(async (tx) => {
    const row = await loadEvent(tx, schoolId, eventPublicId);
    if (!row) return notFound();
    if (!canManageEventAudience(context.permissions, row.audience, "write"))
      return forbidden();
    const audience = input.audience ?? row.audience;
    if (!canManageEventAudience(context.permissions, audience, "write"))
      return forbidden();
    const startsAt = input.startsAt ? new Date(input.startsAt) : row.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : row.endsAt;
    const timeProblem = validateEventTimes(startsAt, endsAt);
    if (timeProblem) return invalid(timeProblem);

    let productId = row.productId;
    const audienceChanged =
      input.audience !== undefined ||
      input.productId !== undefined ||
      input.communityPlanIds !== undefined;
    if (audienceChanged) {
      const links = await loadEventLinks(tx, [row]);
      const resolved = await resolveAudience(tx, schoolId, {
        audience,
        productId:
          input.productId !== undefined
            ? input.productId
            : (links.product(row)?.publicId ?? null),
        communityPlanIds:
          audience === "community"
            ? (input.communityPlanIds ?? links.planIds(row))
            : [],
      });
      if (!resolved.ok) return resolved;
      productId = resolved.value.productId;
      await replaceEventPlans(tx, schoolId, row.id, resolved.value.planIds, clock);
    }
    const patch = {
      title: input.title?.trim() ?? row.title,
      description: input.description ?? row.description,
      startsAt,
      endsAt,
      timeZone: input.timeZone ?? row.timeZone,
      joinUrl: input.joinUrl !== undefined ? input.joinUrl : row.joinUrl,
      recordingUrl:
        input.recordingUrl !== undefined ? input.recordingUrl : row.recordingUrl,
      audience,
      productId,
      updatedAt: clock.now(),
    };
    await tx.update(schema.events).set(patch).where(eq(schema.events.id, row.id));
    if (startsAt.getTime() !== row.startsAt.getTime()) {
      // A new start time: attendees get their reminders again, for the new time.
      await tx
        .update(schema.eventRsvps)
        .set({ reminder24hSentAt: null, reminder1hSentAt: null })
        .where(eq(schema.eventRsvps.eventId, row.id));
    }
    await audit(tx, context, schoolId, "event.updated", row.publicId, clock);
    const [dto] = await toAdminDtos(tx, [{ ...row, ...patch }]);
    return { ok: true, value: dto! };
  });
}

export async function publishEvent(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  eventPublicId: string,
  clock: Clock,
): Promise<Result<EventDto>> {
  return db.transaction(async (tx) => {
    const row = await loadEvent(tx, schoolId, eventPublicId);
    if (!row) return notFound();
    if (!canManageEventAudience(context.permissions, row.audience, "write"))
      return forbidden();
    if (row.status === "published") {
      const [dto] = await toAdminDtos(tx, [row]);
      return { ok: true, value: dto! };
    }
    if (row.status !== "draft") return invalid("event_cancelled");
    const now = clock.now();
    const [updated] = await tx
      .update(schema.events)
      .set({ status: "published", publishedAt: now, updatedAt: now })
      .where(and(eq(schema.events.id, row.id), eq(schema.events.status, "draft")))
      .returning();
    if (!updated) return invalid("event_not_draft");
    await audit(tx, context, schoolId, "event.published", row.publicId, clock);
    const [dto] = await toAdminDtos(tx, [updated]);
    return { ok: true, value: dto! };
  });
}

/**
 * Cancels a published event. Everyone who said they were going is emailed,
 * unless the event has already ended. The status change is conditional, so a
 * repeated or concurrent cancel emails nobody twice.
 */
export async function cancelEvent(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  eventPublicId: string,
  clock: Clock,
): Promise<Result<EventDto>> {
  return db.transaction(async (tx) => {
    const row = await loadEvent(tx, schoolId, eventPublicId);
    if (!row) return notFound();
    if (!canManageEventAudience(context.permissions, row.audience, "write"))
      return forbidden();
    if (row.status !== "published") {
      return invalid(
        row.status === "cancelled" ? "event_cancelled" : "event_not_published",
      );
    }
    const now = clock.now();
    const [updated] = await tx
      .update(schema.events)
      .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
      .where(and(eq(schema.events.id, row.id), eq(schema.events.status, "published")))
      .returning();
    if (!updated) return invalid("event_cancelled");
    // Everyone going is emailed by the worker (`sendEventCancelledEmails`);
    // the job is saved with the cancellation.
    if (row.endsAt > now) {
      await queueNotificationFanout(
        tx,
        schoolId,
        { kind: "event_cancelled", eventId: updated.id },
        clock,
      );
    }
    await audit(tx, context, schoolId, "event.cancelled", row.publicId, clock);
    const [dto] = await toAdminDtos(tx, [updated]);
    return { ok: true, value: dto! };
  });
}

export async function deleteEvent(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  eventPublicId: string,
  clock: Clock,
): Promise<Result<{ id: string }>> {
  return db.transaction(async (tx) => {
    const row = await loadEvent(tx, schoolId, eventPublicId);
    if (!row) return notFound();
    if (!canManageEventAudience(context.permissions, row.audience, "write"))
      return forbidden();
    await tx.delete(schema.events).where(eq(schema.events.id, row.id));
    await audit(tx, context, schoolId, "event.deleted", row.publicId, clock);
    return { ok: true, value: { id: row.publicId } };
  });
}

export async function listEventRsvps(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  eventPublicId: string,
  query: { response?: EventRsvpResponse; cursor?: string; limit: number },
): Promise<
  Result<{
    items: Array<{
      contactId: string;
      name: string;
      email: string;
      response: EventRsvpResponse;
      respondedAt: string;
    }>;
    nextCursor: string | null;
  }>
> {
  const event = await loadEvent(db, schoolId, eventPublicId);
  if (!event) return notFound();
  if (!canManageEventAudience(context.permissions, event.audience, "read"))
    return forbidden();
  const where: SQL[] = [
    eq(schema.eventRsvps.schoolId, schoolId),
    eq(schema.eventRsvps.eventId, event.id),
  ];
  if (query.response) where.push(eq(schema.eventRsvps.response, query.response));
  if (query.cursor) {
    const after = decodeCursor(query.cursor);
    if (!after) return invalid("invalid_cursor");
    where.push(
      or(
        lt(schema.eventRsvps.updatedAt, after.at),
        and(
          eq(schema.eventRsvps.updatedAt, after.at),
          lt(schema.eventRsvps.id, after.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select({ rsvp: schema.eventRsvps, account: schema.schoolAccounts })
    .from(schema.eventRsvps)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.eventRsvps.schoolAccountId),
    )
    .where(and(...where))
    .orderBy(desc(schema.eventRsvps.updatedAt), desc(schema.eventRsvps.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  return {
    ok: true,
    value: {
      items: page.map(({ rsvp, account }) => ({
        contactId: account.publicId,
        name: account.displayName,
        email: account.email,
        response: rsvp.response,
        respondedAt: serializeDate(rsvp.updatedAt),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(last.rsvp.updatedAt, last.rsvp.id)
          : null,
    },
  };
}

// ---------------------------------------------------------------------------
// The learner site

/** Where an event's page is: public events have one on the open site. */
export function eventPagePath(event: {
  publicId: string;
  audience: EventAudience;
}): string {
  const id = encodeURIComponent(event.publicId);
  return event.audience === "public" ? `/events/${id}` : `/dashboard/events/${id}`;
}

/**
 * An event as one viewer sees it. The join link is only for signed-in people
 * who may attend, and only from 15 minutes before the start until the end;
 * the recording only once it is over. A visitor who isn't signed in never
 * gets either, even for a public event: they are told to sign in instead.
 */
export function toLearnerEventDto(
  row: EventRow,
  input: {
    product: { publicId: string; title: string } | null;
    canAttend: boolean;
    signedIn: boolean;
    rsvp: EventRsvpResponse | null;
    now: Date;
    siteOrigin: string;
  },
): LearnerEventDto {
  const published = row.status === "published";
  const ended = input.now.getTime() >= row.endsAt.getTime();
  // What the viewer would get with access; only signed-in viewers get it.
  const mayJoin = published && input.canAttend && !ended && Boolean(row.joinUrl);
  const mayWatch = published && input.canAttend && ended && Boolean(row.recordingUrl);
  const joinOpen =
    mayJoin &&
    input.signedIn &&
    isEventJoinWindowOpen(input.now, row.startsAt, row.endsAt);
  return {
    id: row.publicId,
    title: row.title,
    description: row.description,
    startsAt: serializeDate(row.startsAt),
    endsAt: serializeDate(row.endsAt),
    timeZone: row.timeZone,
    status: published ? "published" : "cancelled",
    audience: row.audience,
    product: input.product
      ? { id: input.product.publicId, title: input.product.title }
      : null,
    joinUrl: joinOpen ? row.joinUrl : null,
    joinOpensAt: serializeDate(eventJoinOpensAt(row.startsAt)),
    signInToJoin: mayJoin && !input.signedIn,
    recordingUrl: mayWatch && input.signedIn ? row.recordingUrl : null,
    signInToWatch: mayWatch && !input.signedIn,
    rsvp: input.signedIn ? input.rsvp : null,
    canRsvp: published && input.signedIn && input.canAttend && !ended,
    googleCalendarUrl: googleCalendarUrl({
      title: row.title,
      description: eventDescriptionText(row.description),
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      url: `${input.siteOrigin}${eventPagePath(row)}`,
    }),
  };
}

async function viewerRsvps(
  db: AppDb,
  viewer: EventViewer,
  eventIds: readonly string[],
) {
  const answers = new Map<string, EventRsvpResponse>();
  if (!viewer.schoolAccountId || eventIds.length === 0) return answers;
  const rows = await db
    .select({
      eventId: schema.eventRsvps.eventId,
      response: schema.eventRsvps.response,
    })
    .from(schema.eventRsvps)
    .where(
      and(
        eq(schema.eventRsvps.schoolId, viewer.schoolId),
        eq(schema.eventRsvps.schoolAccountId, viewer.schoolAccountId),
        inArray(schema.eventRsvps.eventId, [...eventIds]),
      ),
    );
  for (const row of rows) answers.set(row.eventId, row.response);
  return answers;
}

async function siteOrigin(db: AppDb, schoolId: string): Promise<string> {
  return (await schoolSiteUrl(db, schoolId)) ?? "";
}

async function toLearnerDtos(
  db: AppDb,
  viewer: EventViewer,
  rows: readonly EventRow[],
  facts: EventAccessFacts,
  now: Date,
): Promise<LearnerEventDto[]> {
  const [links, answers, origin] = await Promise.all([
    loadEventLinks(db, rows),
    viewerRsvps(
      db,
      viewer,
      rows.map((row) => row.id),
    ),
    siteOrigin(db, viewer.schoolId),
  ]);
  return rows.map((row) =>
    toLearnerEventDto(row, {
      product: links.product(row),
      canAttend: canAttendEvent(audienceRule(row, links), facts),
      signedIn: viewer.schoolAccountId !== null,
      rsvp: answers.get(row.id) ?? null,
      now,
      siteOrigin: origin,
    }),
  );
}

/**
 * The SQL form of `canAttendEvent` for one viewer, so lists page correctly.
 * The rows it returns are checked again with `canAttendEvent`.
 */
async function attendableCondition(
  db: AppDb,
  schoolId: string,
  facts: EventAccessFacts,
): Promise<SQL> {
  const parts: SQL[] = [eq(schema.events.audience, "public")];
  if (facts.staff.products) {
    parts.push(eq(schema.events.audience, "product"));
  } else {
    const productPublicIds = [
      ...new Set(
        facts.memberships
          .filter((row) => row.status === "active" && row.entityType === "product")
          .map((row) => row.entityId),
      ),
    ];
    if (productPublicIds.length > 0) {
      const products = await db
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.schoolId, schoolId),
            inArray(schema.products.publicId, productPublicIds),
          ),
        );
      if (products.length > 0) {
        parts.push(
          and(
            eq(schema.events.audience, "product"),
            inArray(
              schema.events.productId,
              products.map((row) => row.id),
            ),
          )!,
        );
      }
    }
  }
  if (facts.staff.community) {
    parts.push(eq(schema.events.audience, "community"));
  } else {
    const community = facts.memberships.find(
      (row) =>
        row.status === "active" &&
        row.entityType === "community" &&
        row.entityId === facts.communityPublicId,
    );
    if (community) {
      const anyPlan = db
        .select({ one: sql`1` })
        .from(schema.eventPlans)
        .where(eq(schema.eventPlans.eventId, schema.events.id));
      const planOptions: SQL[] = [notExists(anyPlan)];
      if (community.paymentPlanId) {
        planOptions.push(
          exists(
            db
              .select({ one: sql`1` })
              .from(schema.eventPlans)
              .innerJoin(
                schema.storefrontPlans,
                eq(schema.storefrontPlans.id, schema.eventPlans.paymentPlanId),
              )
              .where(
                and(
                  eq(schema.eventPlans.eventId, schema.events.id),
                  eq(schema.storefrontPlans.publicId, community.paymentPlanId),
                ),
              ),
          ),
        );
      }
      parts.push(and(eq(schema.events.audience, "community"), or(...planOptions))!);
    }
  }
  return or(...parts)!;
}

/**
 * The events a viewer may attend, newest answer aside: published and
 * cancelled ones (drafts never show). `public` lists only public events, for
 * the open site; a signed-in viewer there still sees their own answers.
 */
export async function listViewerEvents(
  db: AppDb,
  viewer: EventViewer,
  query: {
    when: "upcoming" | "past";
    /** Only events for these audiences. */
    audience?: readonly EventAudience[];
    productId?: string;
    cursor?: string;
    limit: number;
  },
  clock: Clock,
  mode: "learner" | "public",
): Promise<Result<{ items: LearnerEventDto[]; nextCursor: string | null }>> {
  const now = clock.now();
  const facts = await viewerEventAccessFacts(
    db,
    viewer.schoolId,
    viewer.schoolAccountId && viewer.authenticationMethod
      ? {
          schoolAccountId: viewer.schoolAccountId,
          authenticationMethod: viewer.authenticationMethod,
        }
      : null,
  );
  const conditions: SQL[] = [
    eq(schema.events.schoolId, viewer.schoolId),
    ne(schema.events.status, "draft"),
    query.when === "upcoming"
      ? gt(schema.events.endsAt, now)
      : lte(schema.events.endsAt, now),
    mode === "public"
      ? eq(schema.events.audience, "public")
      : await attendableCondition(db, viewer.schoolId, facts),
  ];
  if (query.audience?.length)
    conditions.push(inArray(schema.events.audience, [...query.audience]));
  if (query.productId) {
    const [product] = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.schoolId, viewer.schoolId),
          eq(schema.products.publicId, query.productId),
        ),
      )
      .limit(1);
    if (!product) return { ok: true, value: { items: [], nextCursor: null } };
    conditions.push(eq(schema.events.productId, product.id));
  }
  const page = await pageOfEvents(
    db,
    conditions,
    query.when === "upcoming",
    query.cursor,
    query.limit,
  );
  if (!page.ok) return page;
  const links = await loadEventLinks(db, page.value.rows);
  // The SQL filter and the rule agree; this keeps the rule the only authority.
  const rows = page.value.rows.filter((row) =>
    canAttendEvent(audienceRule(row, links), facts),
  );
  return {
    ok: true,
    value: {
      items: await toLearnerDtos(db, viewer, rows, facts, now),
      nextCursor: page.value.nextCursor,
    },
  };
}

/** One event the viewer may attend; anything else is not found. */
async function loadViewerEvent(
  db: AppDb,
  viewer: EventViewer,
  eventPublicId: string,
  mode: "learner" | "public",
): Promise<{ row: EventRow; facts: EventAccessFacts } | null> {
  const row = await loadEvent(db, viewer.schoolId, eventPublicId);
  if (!row || row.status === "draft") return null;
  if (mode === "public" && row.audience !== "public") return null;
  const facts = await viewerEventAccessFacts(
    db,
    viewer.schoolId,
    viewer.schoolAccountId && viewer.authenticationMethod
      ? {
          schoolAccountId: viewer.schoolAccountId,
          authenticationMethod: viewer.authenticationMethod,
        }
      : null,
  );
  const links = await loadEventLinks(db, [row]);
  if (!canAttendEvent(audienceRule(row, links), facts)) return null;
  return { row, facts };
}

export async function getViewerEvent(
  db: AppDb,
  viewer: EventViewer,
  eventPublicId: string,
  clock: Clock,
  mode: "learner" | "public",
): Promise<Result<LearnerEventDto>> {
  const found = await loadViewerEvent(db, viewer, eventPublicId, mode);
  if (!found) return notFound();
  const [dto] = await toLearnerDtos(db, viewer, [found.row], found.facts, clock.now());
  return { ok: true, value: dto! };
}

/**
 * Records a learner's answer. Only published events that have not ended take
 * answers. Saying "going" again keeps the original time; switching to "going"
 * starts it over, so reminders that were due before then are not sent late.
 */
export async function setEventRsvp(
  db: AppDb,
  viewer: EventViewer & { schoolAccountId: string },
  eventPublicId: string,
  response: EventRsvpResponse,
  clock: Clock,
): Promise<Result<LearnerEventDto>> {
  const found = await loadViewerEvent(db, viewer, eventPublicId, "learner");
  if (!found) return notFound();
  const { row } = found;
  const now = clock.now();
  if (row.status === "cancelled") return invalid("event_cancelled");
  if (now.getTime() >= row.endsAt.getTime()) return invalid("event_ended");
  const goingSince = response === "going" ? now : null;
  await db
    .insert(schema.eventRsvps)
    .values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      eventId: row.id,
      schoolAccountId: viewer.schoolAccountId,
      response,
      goingSince,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [schema.eventRsvps.eventId, schema.eventRsvps.schoolAccountId],
      set: {
        response,
        goingSince:
          response === "going"
            ? sql`CASE WHEN ${schema.eventRsvps.response} = 'going' THEN coalesce(${schema.eventRsvps.goingSince}, excluded.going_since) ELSE excluded.going_since END`
            : null,
        updatedAt: now,
      },
    });
  // Saying "going" to a community event earns points; changing it takes them back.
  if (row.audience === "community")
    await pointsForEventRsvp(
      db,
      {
        schoolId: viewer.schoolId,
        schoolAccountId: viewer.schoolAccountId,
        eventId: row.id,
        going: response === "going",
      },
      clock,
    );
  const [dto] = await toLearnerDtos(db, viewer, [row], found.facts, now);
  return { ok: true, value: dto! };
}

/** The `.ics` file for an event the viewer may attend. */
export async function getViewerEventCalendar(
  db: AppDb,
  viewer: EventViewer,
  eventPublicId: string,
  clock: Clock,
  mode: "learner" | "public",
): Promise<
  Result<{ fileName: string; contentType: "text/calendar"; content: string }>
> {
  const found = await loadViewerEvent(db, viewer, eventPublicId, mode);
  if (!found) return notFound();
  const { row } = found;
  const origin = await siteOrigin(db, viewer.schoolId);
  let host = "courselit.app";
  try {
    host = new URL(origin).host || host;
  } catch {
    // No site address: the UID still names the event.
  }
  return {
    ok: true,
    value: {
      fileName: eventIcsFileName(row.title),
      contentType: "text/calendar",
      content: buildEventIcs({
        id: row.publicId,
        title: row.title,
        description: eventDescriptionText(row.description),
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        status: row.status === "cancelled" ? "cancelled" : "published",
        url: `${origin}${eventPagePath(row)}`,
        host,
        now: clock.now(),
        sequence: Math.floor(row.updatedAt.getTime() / 1000),
      }),
    },
  };
}

// ---------------------------------------------------------------------------
// Emails

type EventEmailSchool = {
  name: string;
  locale: string;
  origin: string;
};

async function loadEmailSchool(
  db: AppDb,
  schoolId: string,
): Promise<EventEmailSchool | null> {
  const [school] = await db
    .select({ name: schema.schools.name, locale: schema.schools.locale })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const origin = await schoolSiteUrl(db, schoolId);
  if (!school || !origin) return null;
  return { name: school.name, locale: school.locale, origin };
}

/** Renders the reminder an attendee gets before an event, in the school's language. */
export function renderEventReminderEmail(
  school: EventEmailSchool,
  event: Pick<EventRow, "publicId" | "title" | "startsAt" | "timeZone" | "audience">,
) {
  const { locale, t } = createLearnerTranslator(school.locale);
  const time = `${formatEventTime(event.startsAt, { timeZone: event.timeZone, locale })} (${event.timeZone})`;
  return {
    subject: t("emails.eventReminder.subject", { event: event.title }),
    ...renderSchoolEmail({
      schoolName: school.name,
      lang: locale,
      paragraphs: [
        t("emails.eventReminder.body", { event: event.title, time }),
        t("emails.eventReminder.joinHint"),
      ],
      button: {
        label: t("emails.eventReminder.button"),
        url: `${school.origin}${eventPagePath(event)}`,
      },
    }),
  };
}

/** Renders the email attendees get when an event is cancelled. */
export function renderEventCancelledEmail(
  school: EventEmailSchool,
  event: Pick<EventRow, "title" | "startsAt" | "timeZone">,
) {
  const { locale, t } = createLearnerTranslator(school.locale);
  const time = `${formatEventTime(event.startsAt, { timeZone: event.timeZone, locale })} (${event.timeZone})`;
  return {
    subject: t("emails.eventCancelled.subject", { event: event.title }),
    ...renderSchoolEmail({
      schoolName: school.name,
      lang: locale,
      paragraphs: [
        t("emails.eventCancelled.body", { event: event.title, time }),
        t("emails.eventCancelled.apology"),
      ],
      button: {
        label: t("emails.eventCancelled.button"),
        url: `${school.origin}/dashboard/events`,
      },
    }),
  };
}

/**
 * The `event_cancelled` fan-out: emails everyone going to a cancelled event,
 * in batches. Nothing is sent if the event was not cancelled after all.
 */
export async function sendEventCancelledEmails(
  tx: AppDb,
  schoolId: string,
  eventId: string,
  clock: Clock,
) {
  const [event] = await tx
    .select()
    .from(schema.events)
    .where(and(eq(schema.events.schoolId, schoolId), eq(schema.events.id, eventId)))
    .limit(1);
  if (!event || event.status !== "cancelled") return;
  const school = await loadEmailSchool(tx, event.schoolId);
  if (!school) return;
  const attendees = await tx
    .select({
      publicId: schema.schoolAccounts.publicId,
      email: schema.schoolAccounts.email,
    })
    .from(schema.eventRsvps)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.eventRsvps.schoolAccountId),
    )
    .where(
      and(
        eq(schema.eventRsvps.eventId, event.id),
        eq(schema.eventRsvps.response, "going"),
        ne(schema.schoolAccounts.status, "deletion_pending"),
      ),
    );
  if (attendees.length === 0) return;
  const email = renderEventCancelledEmail(school, event);
  await queueSchoolEmails(
    tx,
    event.schoolId,
    attendees.map((attendee) => ({
      to: attendee.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
      idempotencyKey: `event-cancelled:${event.publicId}:${attendee.publicId}`,
      // A cancellation held past the start time is no longer useful.
      expiresAt: event.startsAt,
    })),
    clock,
  );
}
