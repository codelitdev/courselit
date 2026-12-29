import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  claimSystemEmailJobs,
  DEFAULT_SYSTEM_EMAIL_CONCURRENCY,
  drainSystemEmailQueue,
  processNextSystemEmailJob,
  systemEmailConcurrency,
} from "./integration-provisioning.js";
import { createPgliteRuntime } from "./runtime.js";
import { queueSchoolEmail } from "./school-emails.js";
import { seedWorld } from "./seed.js";
import { SendLitApiError } from "./sendlit-client.js";
import {
  type MailStream,
  SystemMailDeliveryError,
  type SystemMailMessage,
} from "./system-mail.js";

const NOW = new Date("2026-03-01T10:00:00.000Z");

async function setup() {
  let at = NOW;
  const clock = { now: () => at, set: (date: Date) => void (at = date) };
  // Self-hosted: no daily caps, so a big burst can be queued.
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const previous = process.env.BILLING_MODE;
  process.env.BILLING_MODE = "oss";
  const queue = async (n: number, stream: MailStream, to = `learner${n}@example.com`) =>
    queueSchoolEmail(
      runtime.db,
      world.schoolA.id,
      {
        to,
        subject: `Email ${n}`,
        html: "<p>Hi</p>",
        text: "Hi",
        idempotencyKey: `${stream}:${n}`,
      },
      clock,
      stream,
    );
  const close = async () => {
    if (previous === undefined) delete process.env.BILLING_MODE;
    else process.env.BILLING_MODE = previous;
    await runtime.close();
  };
  return { runtime, world, clock, queue, close };
}

/** A fake sender that takes `ms` per email and records what it sent. */
function recordingSender(ms = 0) {
  const sent: SystemMailMessage[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const send = async (message: SystemMailMessage) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, ms));
    sent.push(message);
    inFlight -= 1;
    return "console" as const;
  };
  return { sent, send, maxInFlight: () => maxInFlight };
}

describe("platform email queue", () => {
  it("sends sign-in codes first, then transactional mail, then notifications", async () => {
    const { runtime, queue, clock, close } = await setup();
    for (let n = 0; n < 5; n += 1) await queue(n, "notifications");
    await queue(100, "transactional");
    await queue(200, "staff");
    await queue(300, "sign_in");
    const { sent, send } = recordingSender();
    while (await processNextSystemEmailJob(runtime.db, clock, runtime.logger, send)) {
      // one at a time, so the order is the claim order
    }
    const streams = sent.map((message) => message.stream);
    // Staff and transactional mail share a priority, so their order is free.
    expect([streams[0], [streams[1], streams[2]].sort(), ...streams.slice(3)]).toEqual([
      "sign_in",
      ["staff", "transactional"],
      "notifications",
      "notifications",
      "notifications",
      "notifications",
      "notifications",
    ]);
    await close();
  });

  it("lets a sign-in code queued mid-burst jump ahead of the waiting notifications", async () => {
    const { runtime, queue, clock, close } = await setup();
    for (let n = 0; n < 40; n += 1) await queue(n, "notifications");
    const { sent, send: slowSend } = recordingSender(5);
    let queuedCode = false;
    const send = async (message: SystemMailMessage) => {
      if (!queuedCode && sent.length >= 4) {
        queuedCode = true;
        await queue(999, "sign_in", "signing-in@example.com");
      }
      return slowSend(message);
    };
    expect(
      await drainSystemEmailQueue(runtime.db, clock, runtime.logger, { concurrency: 4, send }),
    ).toBe(41);
    const position = sent.findIndex((message) => message.to === "signing-in@example.com");
    expect(position).toBeGreaterThanOrEqual(0);
    // Behind at most the sends already in flight when it was queued.
    expect(position).toBeLessThan(4 + 4 + 1);
    await close();
  });

  it("keeps at most `concurrency` sends in flight", async () => {
    const { runtime, queue, clock, close } = await setup();
    for (let n = 0; n < 30; n += 1) await queue(n, "notifications");
    const sender = recordingSender(3);
    expect(
      await drainSystemEmailQueue(runtime.db, clock, runtime.logger, {
        concurrency: 5,
        send: sender.send,
      }),
    ).toBe(30);
    expect(sender.maxInFlight()).toBe(5);
    expect(sender.sent).toHaveLength(30);
    const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
    expect(jobs.every((job) => job.status === "done")).toBe(true);
    await close();
  });

  it("never sends one email twice when several workers drain at once", async () => {
    const { runtime, queue, clock, close } = await setup();
    for (let n = 0; n < 60; n += 1) await queue(n, n % 3 ? "notifications" : "transactional");
    const sender = recordingSender(1);
    const counts = await Promise.all(
      [1, 2, 3].map(() =>
        drainSystemEmailQueue(runtime.db, clock, runtime.logger, {
          concurrency: 4,
          send: sender.send,
        }),
      ),
    );
    expect(counts.reduce((a, b) => a + b, 0)).toBe(60);
    const keys = sender.sent.map((message) => message.idempotencyKey);
    expect(new Set(keys).size).toBe(60);
    expect(keys).toHaveLength(60);
    await close();
  });

  it("claims only rows still pending", async () => {
    const { runtime, queue, clock, close } = await setup();
    for (let n = 0; n < 3; n += 1) await queue(n, "transactional");
    const [first, second] = await Promise.all([
      claimSystemEmailJobs(runtime.db, clock.now(), 2),
      claimSystemEmailJobs(runtime.db, clock.now(), 2),
    ]);
    const ids = [...first!, ...second!].map((job) => job.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    await close();
  });

  it("retries a failed send with backoff and keeps going with the rest", async () => {
    const { runtime, queue, clock, close } = await setup();
    await queue(1, "transactional", "bad@example.com");
    await queue(2, "transactional", "good@example.com");
    const sent: string[] = [];
    const processed = await drainSystemEmailQueue(runtime.db, clock, runtime.logger, {
      concurrency: 2,
      send: async (message) => {
        if (message.to === "bad@example.com") throw new Error("provider down");
        sent.push(message.to);
        return "console";
      },
    });
    expect(processed).toBe(2);
    expect(sent).toEqual(["good@example.com"]);
    const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
    const bad = jobs.find((job) => (job.payload as { to: string }).to === "bad@example.com");
    expect(bad).toMatchObject({ status: "pending", attempts: 1 });
    expect(bad!.nextAttemptAt.getTime()).toBeGreaterThan(NOW.getTime());
    await close();
  });

  it("puts an email a crashed worker left processing back in the queue", async () => {
    const { runtime, queue, clock, close } = await setup();
    await queue(1, "transactional");
    await claimSystemEmailJobs(runtime.db, clock.now(), 1);
    clock.set(new Date(NOW.getTime() + 16 * 60_000));
    const sender = recordingSender();
    expect(
      await drainSystemEmailQueue(runtime.db, clock, runtime.logger, { send: sender.send }),
    ).toBe(1);
    const [job] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "send_system_email"));
    expect(job!.status).toBe("done");
    await close();
  });
});

const MINUTE = 60_000;

describe("mail the provider doesn't take right away", () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  const jobsOf = ({ runtime }: Setup) =>
    runtime.db.select().from(schema.integrationOutboxJobs);

  /** Runs the worker's drain every `stepMs` for `forMs` of the test's time. */
  async function work(
    { runtime, clock }: Setup,
    send: (message: SystemMailMessage) => Promise<"console">,
    forMs: number,
    stepMs = 5_000,
  ) {
    const paused = new Map<string, Date>();
    for (let spent = 0; spent < forMs; spent += stepMs) {
      await drainSystemEmailQueue(runtime.db, clock, runtime.logger, { send, paused });
      clock.set(new Date(clock.now().getTime() + stepMs));
    }
  }

  /** A provider that takes `limit` emails of `stream` a minute. */
  function limitedSender(clock: Setup["clock"], limit: number, stream: MailStream) {
    const sent: Array<{ to: string; stream: string; at: number }> = [];
    let refused = 0;
    let window = -1;
    let used = 0;
    const send = async (message: SystemMailMessage) => {
      const now = clock.now().getTime();
      if (message.stream === stream) {
        const current = Math.floor(now / MINUTE);
        if (current !== window) {
          window = current;
          used = 0;
        }
        if (used >= limit) {
          refused += 1;
          throw new SendLitApiError("Too many requests", 429, true);
        }
        used += 1;
      }
      sent.push({ to: message.to, stream: message.stream ?? "", at: now });
      return "console" as const;
    };
    return { sent, send, refused: () => refused };
  }

  it("sends all of a burst far over the provider's rate limit", async () => {
    const test = await setup();
    for (let n = 0; n < 100; n += 1) await test.queue(n, "notifications");
    const provider = limitedSender(test.clock, 10, "notifications");
    await work(test, provider.send, 12 * MINUTE);
    expect(provider.sent).toHaveLength(100);
    expect(new Set(provider.sent.map((message) => message.to)).size).toBe(100);
    // Once told to slow down, the rest wait instead of being refused in turn.
    expect(provider.refused()).toBeLessThan(100);
    const jobs = await jobsOf(test);
    expect(jobs.every((job) => job.status === "done" && job.attempts === 0)).toBe(true);
    await test.close();
  }, 30_000);

  it("keeps sending the other streams while one is limited", async () => {
    const test = await setup();
    for (let n = 0; n < 30; n += 1) await test.queue(n, "transactional");
    for (let n = 100; n < 105; n += 1) await test.queue(n, "notifications");
    await test.queue(200, "sign_in");
    const provider = limitedSender(test.clock, 2, "transactional");
    await work(test, provider.send, 5_000);
    const streams = provider.sent.map((message) => message.stream);
    expect(streams.filter((stream) => stream === "notifications")).toHaveLength(5);
    expect(streams.filter((stream) => stream === "sign_in")).toHaveLength(1);
    expect(streams.filter((stream) => stream === "transactional")).toHaveLength(2);
    // At most one refusal per parallel send, not one per waiting email.
    expect(provider.refused()).toBeLessThanOrEqual(DEFAULT_SYSTEM_EMAIL_CONCURRENCY);
    await test.close();
  });

  it("delivers after an outage of hours, soon after it ends", async () => {
    const test = await setup();
    await test.queue(1, "transactional");
    let down = true;
    const sent: number[] = [];
    const send = async () => {
      if (down) throw new SendLitApiError("Service unavailable", 503, true);
      sent.push(test.clock.now().getTime());
      return "console" as const;
    };
    await work(test, send, 6 * 60 * MINUTE, MINUTE);
    expect((await jobsOf(test))[0]).toMatchObject({ status: "pending" });
    down = false;
    const back = test.clock.now().getTime();
    await work(test, send, 11 * MINUTE, MINUTE);
    expect(sent).toHaveLength(1);
    expect(sent[0]! - back).toBeLessThanOrEqual(10 * MINUTE);
    await test.close();
  }, 30_000);

  it("gives up a day after the first failure, not a day after it was queued", async () => {
    const test = await setup();
    await test.queue(1, "transactional");
    // The worker itself was off for two days first.
    test.clock.set(new Date(NOW.getTime() + 48 * 60 * MINUTE));
    const send = async (): Promise<"console"> => {
      throw new Error("provider down");
    };
    await work(test, send, 23 * 60 * MINUTE, 10 * MINUTE);
    expect((await jobsOf(test))[0]).toMatchObject({ status: "pending" });
    await work(test, send, 2 * 60 * MINUTE, 10 * MINUTE);
    expect((await jobsOf(test))[0]).toMatchObject({ status: "failed" });
    await test.close();
  }, 30_000);

  it("fails at once when the message is refused, and waits when the account is", async () => {
    const outcome = async (error: Error) => {
      const test = await setup();
      await test.queue(1, "transactional");
      await work(
        test,
        async () => {
          throw error;
        },
        5_000,
      );
      const [job] = await jobsOf(test);
      await test.close();
      return job!.status;
    };
    const smtp = (code: string, responseCode: number) =>
      new SystemMailDeliveryError(
        "refused",
        Object.assign(new Error("refused"), { code, responseCode }),
      );
    expect(await outcome(new SendLitApiError("Invalid recipient", 422, false))).toBe("failed");
    expect(await outcome(new SendLitApiError("Invalid body", 400, false))).toBe("failed");
    expect(await outcome(smtp("EENVELOPE", 550))).toBe("failed");

    expect(await outcome(new SendLitApiError("Bad key", 401, false))).toBe("pending");
    expect(
      await outcome(new SendLitApiError("Conflict", 409, false, "Team sending is suspended")),
    ).toBe("pending");
    expect(await outcome(smtp("EENVELOPE", 451))).toBe("pending");
    expect(await outcome(smtp("EAUTH", 535))).toBe("pending");
  }, 30_000);

  it("drops a sign-in code that would arrive too late to use", async () => {
    const test = await setup();
    await test.queue(1, "sign_in");
    const sent: string[] = [];
    let down = true;
    const send = async (message: SystemMailMessage) => {
      if (down) throw new SendLitApiError("Service unavailable", 503, true);
      sent.push(message.to);
      return "console" as const;
    };
    await work(test, send, 9 * MINUTE);
    down = false;
    await test.queue(2, "sign_in");
    await work(test, send, 11 * MINUTE, MINUTE);
    expect(sent).toEqual(["learner2@example.com"]);
    expect((await jobsOf(test)).map((job) => job.lastError)).toContain("expired");
    await test.close();
  });
});

describe("systemEmailConcurrency", () => {
  it("reads SYSTEM_EMAIL_CONCURRENCY within 1 to 50", () => {
    expect(systemEmailConcurrency({})).toBe(DEFAULT_SYSTEM_EMAIL_CONCURRENCY);
    expect(systemEmailConcurrency({ SYSTEM_EMAIL_CONCURRENCY: "3" })).toBe(3);
    expect(systemEmailConcurrency({ SYSTEM_EMAIL_CONCURRENCY: "500" })).toBe(50);
    expect(systemEmailConcurrency({ SYSTEM_EMAIL_CONCURRENCY: "0" })).toBe(
      DEFAULT_SYSTEM_EMAIL_CONCURRENCY,
    );
    expect(systemEmailConcurrency({ SYSTEM_EMAIL_CONCURRENCY: "x" })).toBe(
      DEFAULT_SYSTEM_EMAIL_CONCURRENCY,
    );
  });
});
