import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { serializeDate } from "@codelitdev/platform";
import { inArray } from "drizzle-orm";
import { Client, type ClientConfig } from "pg";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * Live notification streams (the `/notifications/stream` SSE endpoints).
 *
 * `publishNotification` delivers to this process's open streams at once. When
 * a bus is running (`startNotificationBus`, on the API and the worker), it
 * also tells every other process: the publishes of one tick are coalesced into
 * a few Postgres `NOTIFY`s on {@link NOTIFICATION_CHANNEL}, each well under
 * Postgres's 8000-byte payload limit and holding only ids. Every API process
 * `LISTEN`s, keeps the references whose recipient has a stream open here,
 * loads those notifications from the database and hands them to the streams.
 * A process ignores its own `NOTIFY`s, since it delivered them already.
 *
 * The listening connection reconnects with backoff when it drops; whatever
 * was published while it was down is not replayed (the inbox still has it).
 */

export type NotificationStreamAudience = "admin" | "learner";

export type NotificationStreamItem = {
  id: string;
  type: string;
  title: string;
  body: string;
  href: string | null;
  readAt: string | null;
  createdAt: string;
};

export type NotificationStreamEvent = {
  audience: NotificationStreamAudience;
  schoolId: string;
  recipientId: string;
  notification: NotificationStreamItem;
};

type NotificationStreamListener = (event: NotificationStreamEvent) => void;

type StreamTarget = Pick<NotificationStreamEvent, "audience" | "schoolId" | "recipientId">;

/** What crosses processes: the notification's public id and who it is for. */
export type NotificationRef = StreamTarget & { notificationId: string };

export const NOTIFICATION_CHANNEL = "courselit_notifications";
/** Postgres refuses payloads of 8000 bytes or more; stay clear of it. */
export const MAX_NOTIFY_PAYLOAD_BYTES = 7_000;

/** How a hub reaches the other processes (Postgres in production). */
export type NotificationTransport = {
  notify(payload: string): Promise<void>;
  /** Starts listening; the returned function stops. */
  listen(onPayload: (payload: string) => void): Promise<() => Promise<void>>;
};

/** Loads the notifications the references name, keyed by public id. */
export type NotificationLoader = (
  refs: NotificationRef[],
) => Promise<Map<string, NotificationStreamItem & { schoolId: string; schoolAccountId: string }>>;

type Logger = {
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
};

/**
 * Payload: `{ o: origin, s: { [schoolId]: [[audience, recipientId, notificationId], ...] } }`
 * with audience `a` (admin) or `l` (learner).
 */
type WirePayload = {
  o: string;
  s: Record<string, Array<[string, string, string]>>;
};

function keyOf(target: StreamTarget): string {
  return `${target.audience}:${target.schoolId}:${target.recipientId}`;
}

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

/**
 * Packs references into as few payloads as fit {@link MAX_NOTIFY_PAYLOAD_BYTES}.
 * Exported for tests.
 */
export function packNotificationRefs(
  origin: string,
  refs: NotificationRef[],
  maxBytes = MAX_NOTIFY_PAYLOAD_BYTES,
): string[] {
  const payloads: string[] = [];
  let current: WirePayload = { o: origin, s: {} };
  // Bytes of `current` once serialized, tracked as entries are added.
  let size = byteLength(JSON.stringify(current));
  let entries = 0;
  for (const ref of refs) {
    const entry: [string, string, string] = [
      ref.audience === "admin" ? "a" : "l",
      ref.recipientId,
      ref.notificationId,
    ];
    // The entry and its comma; a school seen first also adds `,"id":[]`.
    const entryBytes = byteLength(JSON.stringify(entry)) + 1;
    const schoolBytes = byteLength(JSON.stringify(ref.schoolId)) + 4;
    const cost = () => entryBytes + (current.s[ref.schoolId] ? 0 : schoolBytes);
    if (entries > 0 && size + cost() > maxBytes) {
      payloads.push(JSON.stringify(current));
      current = { o: origin, s: {} };
      size = byteLength(JSON.stringify(current));
      entries = 0;
    }
    size += cost();
    const list = current.s[ref.schoolId] ?? [];
    list.push(entry);
    current.s[ref.schoolId] = list;
    entries += 1;
  }
  if (entries > 0) payloads.push(JSON.stringify(current));
  return payloads;
}

/** Reads a payload; anything malformed yields nothing. Exported for tests. */
export function unpackNotificationRefs(
  payload: string,
): { origin: string; refs: NotificationRef[] } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { o, s } = parsed as Partial<WirePayload>;
  if (typeof o !== "string" || !s || typeof s !== "object") return null;
  const refs: NotificationRef[] = [];
  for (const [schoolId, entries] of Object.entries(s)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 3) continue;
      const [audience, recipientId, notificationId] = entry;
      if (
        (audience !== "a" && audience !== "l") ||
        typeof recipientId !== "string" ||
        typeof notificationId !== "string"
      ) {
        continue;
      }
      refs.push({
        audience: audience === "a" ? "admin" : "learner",
        schoolId,
        recipientId,
        notificationId,
      });
    }
  }
  return { origin: o, refs };
}

/** The default loader: one query for every notification a payload names. */
export function databaseNotificationLoader(db: AppDb): NotificationLoader {
  return async (refs) => {
    const ids = [...new Set(refs.map((ref) => ref.notificationId))];
    const found = new Map<
      string,
      NotificationStreamItem & { schoolId: string; schoolAccountId: string }
    >();
    if (ids.length === 0) return found;
    const rows = await db
      .select()
      .from(schema.notifications)
      .where(inArray(schema.notifications.publicId, ids));
    for (const row of rows) {
      found.set(row.publicId, {
        id: row.publicId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
        readAt: row.readAt ? serializeDate(row.readAt) : null,
        createdAt: serializeDate(row.createdAt),
        schoolId: row.schoolId,
        schoolAccountId: row.schoolAccountId,
      });
    }
    return found;
  };
}

export type NotificationBusOptions = {
  transport: NotificationTransport;
  /** Loads what other processes published; needed only when listening. */
  load?: NotificationLoader;
  /** Whether this process has streams to feed (the API) or only publishes. */
  listen?: boolean;
  logger?: Logger;
  /** How long publishes gather before they go out together. */
  flushDelayMs?: number;
  /** A notification created in a transaction may not be visible yet when its
   * NOTIFY arrives; references not found are looked up again after these. */
  retryDelaysMs?: number[];
};

/**
 * One process's live notification streams. The module keeps one; tests make
 * several to stand in for several processes.
 */
export class NotificationHub {
  readonly origin = randomUUID();
  private readonly events = new EventEmitter();
  /** Open streams here, by audience, school and recipient. */
  private readonly listeners = new Map<string, number>();
  private bus: (NotificationBusOptions & { stopListening?: () => Promise<void> }) | null =
    null;
  private queue: NotificationRef[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor() {
    this.events.setMaxListeners(0);
  }

  publish(event: NotificationStreamEvent): void {
    this.deliver(event);
    if (!this.bus) return;
    this.queue.push({
      audience: event.audience,
      schoolId: event.schoolId,
      recipientId: event.recipientId,
      notificationId: event.notification.id,
    });
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, this.bus.flushDelayMs ?? 10);
  }

  subscribe(target: StreamTarget, listener: NotificationStreamListener): () => void {
    const key = keyOf(target);
    const handler = (event: NotificationStreamEvent) => listener(event);
    this.events.on(key, handler);
    this.listeners.set(key, (this.listeners.get(key) ?? 0) + 1);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.events.off(key, handler);
      const left = (this.listeners.get(key) ?? 1) - 1;
      if (left > 0) this.listeners.set(key, left);
      else this.listeners.delete(key);
    };
  }

  /** Sends what is queued now instead of after the flush delay. */
  flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const refs = this.queue;
    this.queue = [];
    const bus = this.bus;
    if (!bus || refs.length === 0) return this.flushing;
    this.flushing = this.flushing.then(async () => {
      for (const payload of packNotificationRefs(this.origin, refs)) {
        try {
          await bus.transport.notify(payload);
        } catch (error) {
          // Other processes miss these live; their inboxes still have them.
          bus.logger?.warn(
            { error: error instanceof Error ? error.message : String(error) },
            "notification stream NOTIFY failed",
          );
        }
      }
    });
    return this.flushing;
  }

  async start(options: NotificationBusOptions): Promise<() => Promise<void>> {
    await this.stop();
    this.bus = { ...options };
    if (options.listen) {
      if (!options.load) throw new Error("notification_bus_loader_required");
      const bus = this.bus;
      bus.stopListening = await options.transport.listen((payload) => {
        void this.receive(payload, bus).catch((error: unknown) => {
          bus.logger?.error(
            { error: error instanceof Error ? error.message : String(error) },
            "notification stream delivery failed",
          );
        });
      });
    }
    return () => this.stop();
  }

  async stop(): Promise<void> {
    const bus = this.bus;
    if (!bus) return;
    await this.flush();
    this.bus = null;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    await bus.stopListening?.();
  }

  private deliver(event: NotificationStreamEvent): void {
    this.events.emit(keyOf(event), event);
  }

  private async receive(
    payload: string,
    bus: NotificationBusOptions,
  ): Promise<void> {
    const message = unpackNotificationRefs(payload);
    if (!message || message.origin === this.origin) return;
    const wanted = message.refs.filter((ref) => this.listeners.has(keyOf(ref)));
    await this.loadAndDeliver(wanted, bus, 0);
  }

  private async loadAndDeliver(
    refs: NotificationRef[],
    bus: NotificationBusOptions,
    attempt: number,
  ): Promise<void> {
    if (refs.length === 0 || !bus.load) return;
    const found = await bus.load(refs);
    const missing: NotificationRef[] = [];
    for (const ref of refs) {
      const item = found.get(ref.notificationId);
      if (!item) {
        missing.push(ref);
        continue;
      }
      // Only ever to the recipient the row belongs to.
      if (item.schoolId !== ref.schoolId || item.schoolAccountId !== ref.recipientId) continue;
      const { schoolId: _schoolId, schoolAccountId: _accountId, ...notification } = item;
      this.deliver({
        audience: ref.audience,
        schoolId: ref.schoolId,
        recipientId: ref.recipientId,
        notification,
      });
    }
    const delays = bus.retryDelaysMs ?? [250, 2_000];
    const delay = delays[attempt];
    if (missing.length === 0 || delay === undefined || this.bus !== bus) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      if (this.bus !== bus) return;
      void this.loadAndDeliver(
        missing.filter((ref) => this.listeners.has(keyOf(ref))),
        bus,
        attempt + 1,
      ).catch(() => undefined);
    }, delay);
    this.retryTimers.add(timer);
  }
}

/**
 * Postgres transport: NOTIFY through the app's pool, LISTEN on a connection of
 * its own that reconnects with backoff (1 s doubling to 30 s) when it drops or
 * stops answering the periodic ping.
 */
export function postgresNotificationTransport(options: {
  /** Runs `SELECT pg_notify(channel, payload)`; normally the app's pool. */
  query: (text: string, values: unknown[]) => Promise<unknown>;
  connection: ClientConfig;
  channel?: string;
  logger?: Logger;
  /** For tests. */
  createClient?: (config: ClientConfig) => ListenClient;
  pingIntervalMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}): NotificationTransport {
  const channel = options.channel ?? NOTIFICATION_CHANNEL;
  const createClient =
    options.createClient ?? ((config: ClientConfig) => new Client(config) as ListenClient);
  return {
    async notify(payload) {
      await options.query("SELECT pg_notify($1, $2)", [channel, payload]);
    },
    async listen(onPayload) {
      let stopped = false;
      let client: ListenClient | null = null;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let pingTimer: ReturnType<typeof setInterval> | null = null;
      const initialBackoff = options.initialBackoffMs ?? 1_000;
      let backoff = initialBackoff;
      const maxBackoff = options.maxBackoffMs ?? 30_000;

      const drop = (current: ListenClient, reason: unknown) => {
        if (client !== current) return;
        client = null;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = null;
        current.removeAllListeners?.("notification");
        void current.end().catch(() => undefined);
        if (stopped) return;
        options.logger?.warn(
          {
            error: reason instanceof Error ? reason.message : String(reason),
            retryInMs: backoff,
          },
          "notification stream LISTEN connection lost",
        );
        retryTimer = setTimeout(() => {
          retryTimer = null;
          void connect();
        }, backoff);
        backoff = Math.min(backoff * 2, maxBackoff);
      };

      const connect = async (): Promise<void> => {
        if (stopped) return;
        const next = createClient({ ...options.connection, keepAlive: true });
        client = next;
        next.on("error", (error: unknown) => drop(next, error));
        next.on("end", () => drop(next, new Error("connection_ended")));
        next.on("notification", (message: { channel: string; payload?: string }) => {
          if (message.channel === channel && message.payload) onPayload(message.payload);
        });
        try {
          await next.connect();
          await next.query(`LISTEN ${quoteIdentifier(channel)}`);
        } catch (error) {
          drop(next, error);
          return;
        }
        if (stopped || client !== next) return;
        backoff = initialBackoff;
        pingTimer = setInterval(() => {
          next.query("SELECT 1").catch((error: unknown) => drop(next, error));
        }, options.pingIntervalMs ?? 30_000);
        pingTimer.unref?.();
      };

      await connect();
      return async () => {
        stopped = true;
        if (retryTimer) clearTimeout(retryTimer);
        if (pingTimer) clearInterval(pingTimer);
        const current = client;
        client = null;
        if (current) await current.end().catch(() => undefined);
      };
    },
  };
}

/** The parts of a `pg` client the LISTEN connection uses. */
export type ListenClient = {
  connect(): Promise<unknown>;
  query(text: string): Promise<unknown>;
  end(): Promise<unknown>;
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeAllListeners?(event?: string): unknown;
};

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

const hub = new NotificationHub();

export function publishNotification(event: NotificationStreamEvent) {
  hub.publish(event);
}

export function subscribeToNotifications(
  target: Pick<NotificationStreamEvent, "audience" | "schoolId" | "recipientId">,
  listener: NotificationStreamListener,
) {
  return hub.subscribe(target, listener);
}

/**
 * Connects this process's streams to the other processes through Postgres.
 * The API listens (it holds the streams); the worker and scripts only publish.
 * Returns a function that sends what is queued and disconnects.
 */
export function startNotificationBus(options: {
  db: AppDb;
  /** The app's pool, for NOTIFY. */
  pool: { query: (text: string, values: unknown[]) => Promise<unknown> };
  databaseUrl: string;
  listen: boolean;
  logger?: Logger;
}): Promise<() => Promise<void>> {
  return hub.start({
    transport: postgresNotificationTransport({
      query: (text, values) => options.pool.query(text, values),
      connection: { connectionString: options.databaseUrl },
      logger: options.logger,
    }),
    load: databaseNotificationLoader(options.db),
    listen: options.listen,
    logger: options.logger,
  });
}

/** Sends the publishes still gathering (before a short-lived process exits). */
export function flushNotificationBus(): Promise<void> {
  return hub.flush();
}
