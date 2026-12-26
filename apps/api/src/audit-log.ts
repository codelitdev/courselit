import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import { and, desc, eq, inArray, lt, ne, notLike, or, type SQL } from "drizzle-orm";
import { ORDER_BUMP_SHOWN_ACTION } from "./checkout-items.js";
import * as schema from "./db/schema/index.js";
import { CONTACT_PUBLIC_ID_PREFIX } from "./public-id-prefixes.js";
import type { AppDb } from "./types.js";

export type AuditEventDto = {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string;
  actor: { kind: "user" | "system"; name: string | null; email: string | null };
  createdAt: string;
};

/** A position in the newest-first list: the last event's time and id. */
export function encodeAuditCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString("base64url");
}

export function decodeAuditCursor(
  cursor: string,
): { createdAt: Date; id: string } | null {
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const createdAt = new Date(at ?? "");
  if (!id || Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(id))
    return null;
  return { createdAt, id };
}

/** Who made a change and in which request, for its audit log entry. */
export type AuditActor = { actorId: string; requestId: string };

/** Add one entry to a school's audit log. */
export async function recordAuditEvent(
  db: AppDb,
  input: AuditActor & {
    schoolId: string;
    action: string;
    resourceType: string;
    resourceId: string;
  },
  clock: Clock,
): Promise<void> {
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    actorId: input.actorId,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    requestId: input.requestId,
    createdAt: clock.now(),
  });
}

/** Add a refund or dispute the payment provider reported to the audit log. */
export function recordPaymentReversal(
  db: AppDb,
  input: {
    schoolId: string;
    kind: "storefront_payment" | "community_payment";
    change: "partially_refunded" | "refunded" | "disputed";
    paymentPublicId: string;
    requestId: string;
  },
  clock: Clock,
): Promise<void> {
  return recordAuditEvent(
    db,
    {
      schoolId: input.schoolId,
      actorId: "payment:webhook",
      requestId: input.requestId,
      action: `${input.kind}.${input.change}`,
      resourceType: input.kind,
      resourceId: input.paymentPublicId,
    },
    clock,
  );
}

/**
 * The audit actions for a change of a school's sign-in methods: one per method
 * turned on or off.
 */
export function loginMethodChanges(
  before: readonly string[],
  after: readonly string[],
): { action: "login_method.enabled" | "login_method.disabled"; method: string }[] {
  return [
    ...after
      .filter((method) => !before.includes(method))
      .map((method) => ({ action: "login_method.enabled" as const, method })),
    ...before
      .filter((method) => !after.includes(method))
      .map((method) => ({ action: "login_method.disabled" as const, method })),
  ];
}

type AuditedSequence = {
  type: string;
  emails?: readonly { delayInMillis?: unknown }[];
};

/** A broadcast's send time: a timestamp, as a number or a string. */
function broadcastSendAt(sequence: AuditedSequence): number | null {
  const value = sequence.emails?.[0]?.delayInMillis;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The audit action for a broadcast or sequence change. Starting a broadcast
 * sends it, or schedules it when its send time is still ahead.
 */
export function sequenceAuditAction(
  sequence: AuditedSequence,
  change: "created" | "started" | "paused",
  now: Date,
): string {
  if (sequence.type !== "broadcast") return `sequence.${change}`;
  if (change !== "started") return `broadcast.${change}`;
  const sendAt = broadcastSendAt(sequence);
  return sendAt !== null && sendAt > now.getTime() ? "broadcast.scheduled" : "broadcast.sent";
}

/** A learner's action is recorded under their school account's public id. */
export function isLearnerActorId(actorId: string): boolean {
  return actorId.startsWith(`${CONTACT_PUBLIC_ID_PREFIX}_`);
}

/**
 * A school's audit log, newest first (docs/wip/plan-limits.md, section 4).
 * `billing.*` events are included only when `includeBilling` is set: for the
 * owner in a browser session, never for API keys, OAuth or MCP (S9, S30).
 */
export async function listAuditEvents(
  db: AppDb,
  input: { schoolId: string; cursor?: string; limit: number; includeBilling: boolean },
): Promise<
  | { ok: true; value: { items: AuditEventDto[]; nextCursor: string | null } }
  | { ok: false; error: PlatformError }
> {
  const conditions: SQL[] = [
    eq(schema.auditEvents.schoolId, input.schoolId),
    // Kept for analytics only: one per checkout that showed an order bump.
    ne(schema.auditEvents.action, ORDER_BUMP_SHOWN_ACTION),
  ];
  if (!input.includeBilling)
    conditions.push(notLike(schema.auditEvents.action, "billing.%"));
  if (input.cursor) {
    const after = decodeAuditCursor(input.cursor);
    if (!after) return { ok: false, error: createPlatformError("validation_failed") };
    conditions.push(
      or(
        lt(schema.auditEvents.createdAt, after.createdAt),
        and(
          eq(schema.auditEvents.createdAt, after.createdAt),
          lt(schema.auditEvents.id, after.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.auditEvents)
    .where(and(...conditions))
    .orderBy(desc(schema.auditEvents.createdAt), desc(schema.auditEvents.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);

  const userIds = [
    ...new Set(page.map((row) => row.actorId).filter((id) => !id.startsWith("system"))),
  ];
  const users = userIds.length
    ? await db
        .select({
          id: schema.user.id,
          name: schema.user.name,
          email: schema.user.email,
        })
        .from(schema.user)
        .where(inArray(schema.user.id, userIds))
    : [];
  // Learners act under their school account's public id (`cnt_...`), not a
  // platform user id, so they are named from the school's accounts.
  const learnerIds = userIds.filter(isLearnerActorId);
  const learners = learnerIds.length
    ? await db
        .select({
          id: schema.schoolAccounts.publicId,
          name: schema.schoolAccounts.displayName,
          email: schema.schoolAccounts.email,
        })
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, input.schoolId),
            inArray(schema.schoolAccounts.publicId, learnerIds),
          ),
        )
    : [];
  const byId = new Map([...users, ...learners].map((actor) => [actor.id, actor]));

  return {
    ok: true,
    value: {
      items: page.map((row) => {
        const user = byId.get(row.actorId);
        return {
          id: row.id,
          action: row.action,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          actor: row.actorId.startsWith("system")
            ? { kind: "system" as const, name: null, email: null }
            : {
                kind: "user" as const,
                name: user?.name || null,
                email: user?.email ?? null,
              },
          createdAt: row.createdAt.toISOString(),
        };
      }),
      nextCursor:
        rows.length > input.limit && page.length
          ? encodeAuditCursor(page[page.length - 1]!)
          : null,
    },
  };
}
