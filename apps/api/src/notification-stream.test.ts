import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  databaseNotificationLoader,
  type ListenClient,
  MAX_NOTIFY_PAYLOAD_BYTES,
  type NotificationLoader,
  type NotificationRef,
  type NotificationStreamEvent,
  type NotificationStreamItem,
  NotificationHub,
  type NotificationTransport,
  packNotificationRefs,
  postgresNotificationTransport,
  unpackNotificationRefs,
} from "./notification-stream.js";
import { createAdminNotification } from "./notifications.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";

const SCHOOL = "11111111-1111-4111-8111-111111111111";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function uuidLike(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function item(id: string): NotificationStreamItem {
  return {
    id,
    type: "community_comment",
    title: `title ${id}`,
    body: "body",
    href: null,
    readAt: null,
    createdAt: "2026-06-01T00:00:00.000Z",
  };
}

function event(recipientId: string, id: string, audience: "admin" | "learner" = "learner") {
  return { audience, schoolId: SCHOOL, recipientId, notification: item(id) } as NotificationStreamEvent;
}

/** Postgres NOTIFY stand-in: every listener hears every payload, its own too. */
function fakeChannel() {
  const listeners = new Set<(payload: string) => void>();
  const sent: string[] = [];
  const transport: NotificationTransport = {
    async notify(payload) {
      sent.push(payload);
      expect(Buffer.byteLength(payload)).toBeLessThan(8000);
      for (const listener of listeners) queueMicrotask(() => listener(payload));
    },
    async listen(onPayload) {
      listeners.add(onPayload);
      return async () => {
        listeners.delete(onPayload);
      };
    },
  };
  return { transport, sent };
}

/** A database of notifications, by public id, owned by `owner`. */
function fakeLoader(rows: Map<string, string>) {
  const calls: NotificationRef[][] = [];
  const load: NotificationLoader = async (refs) => {
    calls.push(refs);
    const found = new Map();
    for (const ref of refs) {
      const owner = rows.get(ref.notificationId);
      if (owner) {
        found.set(ref.notificationId, {
          ...item(ref.notificationId),
          schoolId: SCHOOL,
          schoolAccountId: owner,
        });
      }
    }
    return found;
  };
  return { load, calls };
}

describe("notification payloads", () => {
  it("packs hundreds of references into a few payloads under the NOTIFY limit", () => {
    const refs: NotificationRef[] = Array.from({ length: 500 }, (_, i) => ({
      audience: i % 2 ? "admin" : "learner",
      schoolId: i % 7 === 0 ? uuidLike(999_999) : SCHOOL,
      recipientId: uuidLike(i),
      notificationId: `ntf_${i.toString(16).padStart(32, "0")}`,
    }));
    const payloads = packNotificationRefs("origin", refs);
    expect(payloads.length).toBeGreaterThan(1);
    expect(payloads.length).toBeLessThanOrEqual(12);
    for (const payload of payloads) {
      expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(MAX_NOTIFY_PAYLOAD_BYTES);
    }
    const back = payloads.flatMap((payload) => unpackNotificationRefs(payload)!.refs);
    const key = (ref: NotificationRef) => JSON.stringify(ref);
    expect(back.map(key).sort()).toEqual(refs.map(key).sort());
    expect(unpackNotificationRefs(payloads[0]!)!.origin).toBe("origin");
  });

  it("ignores malformed payloads", () => {
    expect(unpackNotificationRefs("not json")).toBeNull();
    expect(unpackNotificationRefs("{}")).toBeNull();
    expect(
      unpackNotificationRefs(JSON.stringify({ o: "x", s: { [SCHOOL]: [["z", "a", "b"], ["l", 1, "b"]] } }))!
        .refs,
    ).toEqual([]);
  });
});

describe("notification hub across processes", () => {
  it("delivers a notification published in one process to a stream open in another", async () => {
    const channel = fakeChannel();
    const db = fakeLoader(new Map([["ntf_1", "learner-1"]]));
    const worker = new NotificationHub();
    const api = new NotificationHub();
    const stopWorker = await worker.start({ transport: channel.transport, listen: false });
    const stopApi = await api.start({ transport: channel.transport, load: db.load, listen: true });

    const received: NotificationStreamEvent[] = [];
    const unsubscribe = api.subscribe(
      { audience: "learner", schoolId: SCHOOL, recipientId: "learner-1" },
      (e) => received.push(e),
    );
    worker.publish(event("learner-1", "ntf_1"));
    await worker.flush();
    await wait(5);
    expect(received.map((e) => e.notification)).toEqual([item("ntf_1")]);

    unsubscribe();
    await Promise.all([stopWorker(), stopApi()]);
  });

  it("delivers once in the publishing process and never echoes its own NOTIFY", async () => {
    const channel = fakeChannel();
    const db = fakeLoader(new Map([["ntf_2", "learner-2"]]));
    const api = new NotificationHub();
    const stop = await api.start({ transport: channel.transport, load: db.load, listen: true });
    const received: string[] = [];
    api.subscribe({ audience: "learner", schoolId: SCHOOL, recipientId: "learner-2" }, (e) =>
      received.push(e.notification.id),
    );
    api.publish(event("learner-2", "ntf_2"));
    await api.flush();
    await wait(5);
    expect(received).toEqual(["ntf_2"]);
    expect(channel.sent).toHaveLength(1);
    expect(db.calls).toHaveLength(0);
    await stop();
  });

  it("coalesces a burst of publishes into a few NOTIFYs and loads only recipients with a stream open", async () => {
    const channel = fakeChannel();
    const rows = new Map<string, string>();
    for (let i = 0; i < 400; i++) rows.set(`ntf_${i}`, `learner-${i}`);
    const db = fakeLoader(rows);
    const worker = new NotificationHub();
    const api = new NotificationHub();
    await worker.start({ transport: channel.transport, listen: false, flushDelayMs: 5 });
    await api.start({ transport: channel.transport, load: db.load, listen: true });
    const received: string[] = [];
    for (const n of [3, 250]) {
      api.subscribe(
        { audience: "learner", schoolId: SCHOOL, recipientId: `learner-${n}` },
        (e) => received.push(e.notification.id),
      );
    }

    for (let i = 0; i < 400; i++) worker.publish(event(`learner-${i}`, `ntf_${i}`));
    expect(channel.sent).toHaveLength(0);
    await wait(30);
    await worker.flush();
    await wait(5);

    expect(channel.sent.length).toBeGreaterThan(0);
    expect(channel.sent.length).toBeLessThanOrEqual(10);
    expect(received.sort()).toEqual(["ntf_250", "ntf_3"]);
    const loaded = db.calls.flat().map((ref) => ref.notificationId);
    expect(loaded.sort()).toEqual(["ntf_250", "ntf_3"]);
    await Promise.all([worker.stop(), api.stop()]);
  });

  it("looks again for a notification whose transaction had not committed yet", async () => {
    const channel = fakeChannel();
    const rows = new Map<string, string>();
    const db = fakeLoader(rows);
    const worker = new NotificationHub();
    const api = new NotificationHub();
    await worker.start({ transport: channel.transport, listen: false });
    await api.start({
      transport: channel.transport,
      load: db.load,
      listen: true,
      retryDelaysMs: [20],
    });
    const received: string[] = [];
    api.subscribe({ audience: "learner", schoolId: SCHOOL, recipientId: "learner-9" }, (e) =>
      received.push(e.notification.id),
    );
    worker.publish(event("learner-9", "ntf_9"));
    await worker.flush();
    await wait(5);
    expect(received).toEqual([]);
    rows.set("ntf_9", "learner-9"); // the commit
    await wait(40);
    expect(received).toEqual(["ntf_9"]);
    expect(db.calls).toHaveLength(2);
    await Promise.all([worker.stop(), api.stop()]);
  });

  it("never hands a notification to a stream it does not belong to", async () => {
    const channel = fakeChannel();
    // The row belongs to learner-1; a forged reference names learner-2.
    const db = fakeLoader(new Map([["ntf_x", "learner-1"]]));
    const api = new NotificationHub();
    await api.start({ transport: channel.transport, load: db.load, listen: true, retryDelaysMs: [] });
    const received: string[] = [];
    api.subscribe({ audience: "learner", schoolId: SCHOOL, recipientId: "learner-2" }, (e) =>
      received.push(e.notification.id),
    );
    await channel.transport.notify(
      packNotificationRefs("someone-else", [
        { audience: "learner", schoolId: SCHOOL, recipientId: "learner-2", notificationId: "ntf_x" },
      ])[0]!,
    );
    await wait(5);
    expect(received).toEqual([]);
    await api.stop();
  });

  it("only publishes locally when no bus is running", () => {
    const hub = new NotificationHub();
    const received: string[] = [];
    hub.subscribe({ audience: "admin", schoolId: SCHOOL, recipientId: "staff-1" }, (e) =>
      received.push(e.notification.id),
    );
    hub.publish(event("staff-1", "ntf_a", "admin"));
    hub.publish(event("staff-1", "ntf_b", "learner"));
    expect(received).toEqual(["ntf_a"]);
  });
});

/** A `pg` client stand-in that the test can break. */
class FakeClient extends EventEmitter implements ListenClient {
  queries: string[] = [];
  ended = false;
  constructor(private readonly failConnect: boolean) {
    super();
  }
  async connect() {
    if (this.failConnect) throw new Error("connect ECONNREFUSED");
  }
  async query(text: string) {
    if (this.ended) throw new Error("Client was closed");
    this.queries.push(text);
    return {};
  }
  async end() {
    this.ended = true;
  }
}

describe("postgres notification transport", () => {
  it("LISTENs, NOTIFYs through the pool, and reconnects when the connection drops", async () => {
    const clients: FakeClient[] = [];
    // The second attempt fails to connect; the third succeeds.
    const failing = new Set([1]);
    const notified: unknown[][] = [];
    const transport = postgresNotificationTransport({
      query: async (text, values) => {
        notified.push([text, ...values]);
      },
      connection: { connectionString: "postgres://example" },
      createClient: () => {
        const client = new FakeClient(failing.has(clients.length));
        clients.push(client);
        return client;
      },
      initialBackoffMs: 5,
      maxBackoffMs: 20,
      pingIntervalMs: 60_000,
    });
    const payloads: string[] = [];
    const stop = await transport.listen((payload) => payloads.push(payload));
    expect(clients).toHaveLength(1);
    expect(clients[0]!.queries).toEqual(['LISTEN "courselit_notifications"']);

    clients[0]!.emit("notification", { channel: "courselit_notifications", payload: "one" });
    clients[0]!.emit("notification", { channel: "other_channel", payload: "ignored" });
    expect(payloads).toEqual(["one"]);

    clients[0]!.emit("error", new Error("terminating connection due to administrator command"));
    await wait(60);
    expect(clients.length).toBe(3);
    expect(clients[0]!.ended).toBe(true);
    expect(clients[2]!.queries).toEqual(['LISTEN "courselit_notifications"']);
    clients[2]!.emit("notification", { channel: "courselit_notifications", payload: "two" });
    // The dead connection is no longer heard.
    clients[0]!.emit("notification", { channel: "courselit_notifications", payload: "stale" });
    expect(payloads).toEqual(["one", "two"]);

    await transport.notify("three");
    expect(notified).toEqual([["SELECT pg_notify($1, $2)", "courselit_notifications", "three"]]);

    await stop();
    expect(clients[2]!.ended).toBe(true);
    clients[2]!.emit("end");
    await wait(30);
    expect(clients).toHaveLength(3);
  });
});

describe("database notification loader", () => {
  let runtime: Runtime;
  let world: SeededWorld;
  const clock: Clock = { now: () => new Date("2026-06-01T12:00:00.000Z") };

  beforeAll(async () => {
    runtime = await createPgliteRuntime({ clock, billingMode: "cloud" });
    world = await seedWorld(runtime, clock);
  });

  afterAll(async () => {
    await runtime.close();
  });

  it("loads what the inbox shows, with its owner", async () => {
    const [account] = await runtime.db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .innerJoin(schema.memberships, eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id))
      .where(eq(schema.schoolAccounts.schoolId, world.schoolA.id))
      .limit(1);
    const created = await createAdminNotification(
      runtime.db,
      { schoolId: world.schoolA.id, schoolAccountId: account!.id },
      { type: "new_sale", title: "A sale", body: "Someone bought something", href: "/sales" },
      clock,
    );
    expect(created).toBeTruthy();
    const load = databaseNotificationLoader(runtime.db);
    const found = await load([
      {
        audience: "admin",
        schoolId: world.schoolA.id,
        recipientId: account!.id,
        notificationId: created!.id,
      },
      { audience: "admin", schoolId: world.schoolA.id, recipientId: account!.id, notificationId: "ntf_missing" },
    ]);
    expect(found.size).toBe(1);
    expect(found.get(created!.id)).toEqual({
      ...created!,
      schoolId: world.schoolA.id,
      schoolAccountId: account!.id,
    });
  });
});
