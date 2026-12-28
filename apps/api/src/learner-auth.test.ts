import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createExpressApp } from "./express-app.js";
import {
  finishLearnerGoogleSignIn,
  learnerGoogleFailureUrl,
  requestLearnerEmailCode,
  startLearnerGoogleSignIn,
  verifyLearnerEmailCode,
} from "./learner-sign-in.js";
import { authenticateLearner, digestToken, learnerNameIsPlaceholder } from "./learners.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";


// These tests decide for themselves whether Google keys exist. Bun loads the
// developer's .env, so start each test without them and restore them after.
const savedGoogleKeys = [process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET];
beforeEach(() => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});
afterAll(() => {
  if (savedGoogleKeys[0] !== undefined) process.env.GOOGLE_CLIENT_ID = savedGoogleKeys[0];
  if (savedGoogleKeys[1] !== undefined) process.env.GOOGLE_CLIENT_SECRET = savedGoogleKeys[1];
});

describe.serial("learner authentication", () => {
  it("handles school login methods querying", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    // Public endpoint returns computed login methods from env vars
    const pubRes = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/login-methods`,
      headers: { host: "courselit-api:4000" },
    });
    expect(pubRes.status).toBe(200);
    expect(pubRes.body).toMatchObject({
      schoolId: world.schoolA.publicId,
      loginMethods: expect.arrayContaining(["email"]),
      hasGoogle: false,
    });

    // A school host does not stand in for the school id in the path.
    const hostRes = await dispatch(runtime, {
      method: "GET",
      path: "/v1/public/school/login-methods",
      headers: { "x-forwarded-host": "school-a.localhost:3001" },
    });
    expect(hostRes.status).toBe(404);

    const unknownSchoolRes = await dispatch(runtime, {
      method: "GET",
      path: "/v1/public/sch_unknown/login-methods",
      headers: {},
    });
    expect(unknownSchoolRes.status).toBe(404);

    // The admin endpoint reads the same settings, and routes outside the
    // contract are closed to every credential.
    const adminRes = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/login-methods",
      headers: {
        "x-school-id": world.schoolA.publicId,
        cookie: world.owner.sessionCookie,
      },
    });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toMatchObject({ loginMethods: ["email"], googleAvailable: false });
    const unknownRoute = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/login-methods-legacy",
      headers: {
        "x-school-id": world.schoolA.publicId,
        cookie: world.owner.sessionCookie,
      },
    });
    expect(unknownRoute.status).toBe(403);

    await runtime.close();
  });

  it("emails the sign-in code in the school's name", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const requested = await requestLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email: "brand@example.com" },
      clock,
    );
    expect(requested.ok).toBe(true);

    const jobs = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.schoolId, world.schoolA.id));
    const email = jobs
      .map((job) => job.payload as { to?: string; subject?: string; text?: string })
      .find((payload) => payload.to === "brand@example.com");
    expect(email?.subject).toBe("Sign in to School A");
    expect(email?.text).toContain("Enter this code to sign in to School A:");
    expect(email?.text).toContain("expires in 10 minutes");
    // The message is the school's; CourseLit appears only in the badge at the
    // end (docs/wip/plan-limits.md, section 4).
    const [body, badge] = (email?.text ?? "").split("\n\nPowered by CourseLit:");
    expect(`${email?.subject} ${body}`).not.toContain("CourseLit");
    expect(badge).toContain("utm_source=school-a");

    await runtime.close();
  });

  it("counts every guess against a code's limit, even guesses sent at once", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const email = "race-learner@example.com";
    const sent: string[] = [];
    const requested = await requestLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email },
      clock,
      async (message) => {
        sent.push(message.otp);
      },
    );
    expect(requested.ok).toBe(true);
    const code = sent[0]!;
    const wrong = Array.from({ length: 20 }, (_, index) =>
      String((Number(code) + index + 1) % 1_000_000).padStart(6, "0"),
    );

    const guesses = await Promise.all(
      wrong.map((guess) =>
        verifyLearnerEmailCode(
          runtime.db,
          { schoolPublicId: world.schoolA.publicId, email, code: guess },
          clock,
        ),
      ),
    );
    expect(guesses.every((guess) => !guess.ok)).toBe(true);
    const [row] = await runtime.db
      .select({ attempts: schema.schoolLoginCodes.attempts })
      .from(schema.schoolLoginCodes)
      .where(eq(schema.schoolLoginCodes.email, email));
    expect(row?.attempts).toBe(5);

    // The limit is used up, so even the right code no longer works.
    const correct = await verifyLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email, code },
      clock,
    );
    expect(correct.ok).toBe(false);
    await runtime.close();
  });

  it("signs a learner in to one school with an emailed code", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const email = "code-learner@example.com";
    const sent: string[] = [];
    const deliver = async (message: { otp: string }) => {
      sent.push(message.otp);
    };

    const requested = await requestLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email },
      clock,
      deliver,
    );
    expect(requested.ok).toBe(true);
    expect(sent).toHaveLength(1);
    const code = sent[0]!;

    // Asking again straight away is refused.
    const again = await requestLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email },
      clock,
      deliver,
    );
    expect(again).toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        safeDetails: { reason: "sign_in_code_cooldown", retryAfterSeconds: 30 },
      },
    });
    // Over HTTP the wait is also the standard Retry-After header.
    const againOverHttp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/email-code",
      headers: { "x-school-id": world.schoolA.publicId },
      body: { email },
    });
    expect(againOverHttp.status).toBe(429);
    expect(againOverHttp.headers).toEqual({ "Retry-After": "30" });
    expect(againOverHttp.body).toMatchObject({
      code: "rate_limited",
      details: { reason: "sign_in_code_cooldown", retryAfterSeconds: 30 },
    });

    // The code only works for the school it was sent for.
    const otherSchool = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/email-code/verify",
      headers: { "x-school-id": world.schoolB.publicId },
      body: { email, code },
    });
    expect(otherSchool.status).toBe(401);

    const signedIn = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/email-code/verify",
      headers: { "x-school-id": world.schoolA.publicId },
      body: { email, code },
    });
    expect(signedIn.status).toBe(200);
    expect(signedIn.body).toMatchObject({ email, schoolId: world.schoolA.publicId });
    // A brand-new learner's name is made from their email, so the site asks.
    expect(signedIn.body).toMatchObject({ needsName: true });
    expect(signedIn.headers?.["Set-Cookie"]).toContain("courselit.learner.session=");
    expect(signedIn.headers?.["Set-Cookie"]).not.toContain("courselit.session_token");

    // A used code can't sign anyone in again.
    const reused = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/email-code/verify",
      headers: { "x-school-id": world.schoolA.publicId },
      body: { email, code },
    });
    expect(reused.status).toBe(401);

    await runtime.close();
  });

  it("stops accepting a code after five wrong guesses", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const email = "guessed@example.com";
    let code = "";
    await requestLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email },
      clock,
      async (message) => {
        code = message.otp;
      },
    );
    const wrong = code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++) {
      const guess = await verifyLearnerEmailCode(
        runtime.db,
        { schoolPublicId: world.schoolA.publicId, email, code: wrong },
        clock,
      );
      expect(guess.ok).toBe(false);
    }
    const right = await verifyLearnerEmailCode(
      runtime.db,
      { schoolPublicId: world.schoolA.publicId, email, code },
      clock,
    );
    expect(right.ok).toBe(false);

    await runtime.close();
  });

  it("tells a deactivated learner so only after the right code, and starts no session", async () => {
    let now = new Date("2026-03-01T00:00:00.000Z");
    const clock = { now: () => new Date(now) };
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const codes = new Map<string, string>();
      const request = (email: string) =>
        requestLearnerEmailCode(
          runtime.db,
          { schoolPublicId: world.schoolA.publicId, email },
          clock,
          async (message) => {
            codes.set(message.email, message.otp);
          },
        );
      const verify = (email: string, code: string) =>
        dispatch(runtime, {
          method: "POST",
          path: "/v1/learner/auth/email-code/verify",
          headers: { "x-school-id": world.schoolA.publicId },
          body: { email, code },
        });
      const wrong = (email: string) =>
        codes.get(email) === "000000" ? "111111" : "000000";

      const email = "deactivated@example.com";
      const unknown = "never-seen@example.com";
      await request(email);
      expect((await verify(email, codes.get(email)!)).status).toBe(200);
      const [account] = await runtime.db
        .update(schema.schoolAccounts)
        .set({ status: "deactivated" })
        .where(eq(schema.schoolAccounts.email, email))
        .returning();
      await runtime.db
        .delete(schema.schoolSessions)
        .where(eq(schema.schoolSessions.schoolAccountId, account!.id));

      // Asking for a code, and a wrong code, answer as for an unknown address.
      now = new Date("2026-03-01T00:05:00.000Z");
      expect(await request(email)).toEqual({ ok: true, value: null });
      expect(await request(unknown)).toEqual({ ok: true, value: null });
      const refused = await verify(email, wrong(email));
      const refusedUnknown = await verify(unknown, wrong(unknown));
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ details: { reason: "invalid_code" } });
      expect(refused).toEqual(refusedUnknown);

      const right = await verify(email, codes.get(email)!);
      expect(right.status).toBe(401);
      expect(right.body).toMatchObject({ details: { reason: "account_deactivated" } });
      expect(right.headers?.["Set-Cookie"]).toBeUndefined();
      expect(
        await runtime.db
          .select()
          .from(schema.schoolSessions)
          .where(eq(schema.schoolSessions.schoolAccountId, account!.id)),
      ).toEqual([]);
      // The code is used up.
      expect((await verify(email, codes.get(email)!)).body).toMatchObject({
        details: { reason: "invalid_code" },
      });

      // Too many wrong guesses hide it again, even from the right code.
      now = new Date("2026-03-01T00:10:00.000Z");
      await request(email);
      for (let attempt = 0; attempt < 5; attempt++) await verify(email, wrong(email));
      expect((await verify(email, codes.get(email)!)).body).toMatchObject({
        details: { reason: "invalid_code" },
      });
    } finally {
      await runtime.close();
    }
  });

  it("no longer turns a CourseLit session into a school session", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const email = "platform-session@example.com";
    const otp = await runtime.auth.auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    const signedIn = await runtime.auth.auth.api.signInEmailOTP({
      body: { email, otp, name: "Platform Session" },
      asResponse: true,
    });
    expect(signedIn.status).toBe(200);
    const sessionCookie = signedIn.headers.get("set-cookie")?.split(";", 1)[0];
    expect(sessionCookie).toBeTruthy();

    const whoami = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/me",
      headers: { "x-school-id": world.schoolA.publicId, cookie: sessionCookie! },
    });
    expect(whoami.status).toBe(401);
    expect(whoami.headers?.["Set-Cookie"]).toBeUndefined();
    const accounts = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.email, email),
        ),
      );
    expect(accounts).toHaveLength(0);

    await runtime.close();
  });

  it("no longer serves sign-in or sign-up without proof of the email", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    for (const path of ["/v1/learner/auth/sign-up", "/v1/learner/auth/sign-in"]) {
      const response = await dispatch(runtime, {
        method: "POST",
        path,
        headers: { "x-school-id": world.schoolA.publicId },
        body: {
          email: "victim@example.com",
          password: "anything-at-all",
          name: "Victim",
          schoolId: world.schoolA.publicId,
        },
      });
      expect(response.status).not.toBe(200);
      expect(response.status).not.toBe(201);
      expect(response.headers?.["Set-Cookie"]).toBeUndefined();
    }
    await runtime.close();
  });

  it("won't let anyone register someone else's email to take over their learner account", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const app = createExpressApp(runtime);
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
    try {
      const world = await seedWorld(runtime, clock);
      await runtime.db
        .update(schema.schools)
        .set({ loginMethods: ["email", "google"] });
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const email = "victim@example.com";

      // Password sign-up is off, so nobody can claim an address with it.
      const signUp = await fetch(`${base}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "attacker-pass-1", name: "Mallory" }),
      });
      expect(signUp.ok).toBe(false);
      expect(signUp.headers.get("set-cookie")).toBeNull();

      // Even if an unverified user for the address exists (made before this
      // change, or by any other path) with a password and a live session...
      const now = clock.now();
      const userId = "unverified-claimant";
      await runtime.db.insert(schema.user).values({
        id: userId,
        name: "Mallory",
        email,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      });
      await runtime.db.insert(schema.account).values({
        id: "claimant-credential",
        accountId: userId,
        providerId: "credential",
        userId,
        password: "hash",
        createdAt: now,
        updatedAt: now,
      });
      await runtime.db.insert(schema.session).values({
        id: "claimant-session",
        token: "claimant-token",
        userId,
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
        updatedAt: now,
      });

      // ...the real owner proving the address with a school's email code
      // takes the user over and shuts the claimant out.
      const sent: string[] = [];
      const requested = await requestLearnerEmailCode(
        runtime.db,
        { schoolPublicId: world.schoolA.publicId, email },
        clock,
        async (message: { otp: string }) => {
          sent.push(message.otp);
        },
      );
      expect(requested.ok).toBe(true);
      const verified = await verifyLearnerEmailCode(
        runtime.db,
        { schoolPublicId: world.schoolA.publicId, email, code: sent[0]! },
        clock,
      );
      expect(verified.ok).toBe(true);
      const [user] = await runtime.db
        .select()
        .from(schema.user)
        .where(eq(schema.user.id, userId));
      expect(user?.emailVerified).toBe(true);
      expect(
        await runtime.db
          .select()
          .from(schema.account)
          .where(eq(schema.account.userId, userId)),
      ).toHaveLength(0);
      expect(
        await runtime.db
          .select()
          .from(schema.session)
          .where(eq(schema.session.userId, userId)),
      ).toHaveLength(0);
    } finally {
      server.close();
      await runtime.close();
    }
  });

  it("redeems a Google sign-in ticket once, for its school and browser only", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const savedEnv = {
      id: process.env.GOOGLE_CLIENT_ID,
      secret: process.env.GOOGLE_CLIENT_SECRET,
    };
    process.env.GOOGLE_CLIENT_ID = "test-google-client";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
    await runtime.db
      .update(schema.schools)
      .set({ loginMethods: ["email", "google"] });
    try {
      const host = "school-a.localhost:3001";
      const nonce = "n".repeat(43);

      // A host that belongs to another school can't start a sign-in.
      const wrongHost = await startLearnerGoogleSignIn(
        runtime.db,
        {
          schoolPublicId: world.schoolB.publicId,
          host,
          nonce,
          publicApiUrl: "http://api.localhost:4000",
        },
        clock,
      );
      expect(wrongHost.ok).toBe(false);

      const started = await startLearnerGoogleSignIn(
        runtime.db,
        {
          schoolPublicId: world.schoolA.publicId,
          host,
          nonce,
          next: "//evil.example/steal",
          publicApiUrl: "http://api.localhost:4000",
        },
        clock,
      );
      expect(started.ok).toBe(true);
      if (!started.ok) return;
      const begin = new URL(started.value.url);
      expect(begin.origin).toBe("http://api.localhost:4000");
      const requestToken = begin.searchParams.get("request")!;

      const otp = await runtime.auth.auth.api.createVerificationOTP({
        body: { email: "ticket-user@example.com", type: "sign-in" },
      });
      const user = await runtime.auth.auth.api.signInEmailOTP({
        body: { email: "ticket-user@example.com", otp, name: "Ticket User" },
      });
      const finished = await finishLearnerGoogleSignIn(
        runtime.db,
        {
          requestToken,
          user: { id: user.user.id, email: user.user.email, name: user.user.name },
        },
        clock,
      );
      expect(finished.ok).toBe(true);
      if (!finished.ok) return;
      const landing = new URL(finished.value.redirectUrl);
      expect(landing.origin).toBe(`http://${host}`);
      expect(landing.pathname).toBe("/auth/complete");
      expect(landing.searchParams.get("next")).toBe("/dashboard");
      const ticket = new URLSearchParams(landing.hash.slice(1)).get("ticket")!;
      expect(ticket).toBeTruthy();

      // The request is used up.
      const replayed = await finishLearnerGoogleSignIn(
        runtime.db,
        { requestToken, user: { id: user.user.id, email: user.user.email } },
        clock,
      );
      expect(replayed.ok).toBe(false);

      const consume = (headers: Record<string, string>) =>
        dispatch(runtime, {
          method: "POST",
          path: "/v1/auth/tickets/consume",
          headers,
          body: { ticket },
        });
      const nonceCookie = `courselit.login.nonce=${nonce}`;

      // Another browser (no nonce, or a different one) can't redeem it.
      expect((await consume({ "x-school-id": world.schoolA.publicId })).status).toBe(
        401,
      );
      expect(
        (
          await consume({
            "x-school-id": world.schoolA.publicId,
            cookie: `courselit.login.nonce=${"x".repeat(43)}`,
          })
        ).status,
      ).toBe(401);
      // Nor can another school's website.
      expect(
        (await consume({ "x-school-id": world.schoolB.publicId, cookie: nonceCookie }))
          .status,
      ).toBe(401);

      // Two requests at once: exactly one gets a session.
      const results = await Promise.all([
        consume({ "x-school-id": world.schoolA.publicId, cookie: nonceCookie }),
        consume({ "x-school-id": world.schoolA.publicId, cookie: nonceCookie }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 401]);
      const winner = results.find((result) => result.status === 200)!;
      expect(winner.body).toMatchObject({ email: "ticket-user@example.com" });
      expect(winner.headers?.["Set-Cookie"]).toContain("courselit.learner.session=");

      const reuse = await consume({
        "x-school-id": world.schoolA.publicId,
        cookie: nonceCookie,
      });
      expect(reuse.status).toBe(401);
    } finally {
      if (savedEnv.id === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = savedEnv.id;
      if (savedEnv.secret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = savedEnv.secret;
      await runtime.close();
    }
  });

  it("runs Google sign-in on the API host and sends failures back to the school", async () => {
    const savedEnv = {
      id: process.env.GOOGLE_CLIENT_ID,
      secret: process.env.GOOGLE_CLIENT_SECRET,
    };
    process.env.GOOGLE_CLIENT_ID = "test-google-client";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
    const clock = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const app = createExpressApp(runtime);
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
    try {
      const world = await seedWorld(runtime, clock);
      await runtime.db
        .update(schema.schools)
        .set({ loginMethods: ["email", "google"] });
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const started = await startLearnerGoogleSignIn(
        runtime.db,
        {
          schoolPublicId: world.schoolA.publicId,
          host: "school-a.localhost:3001",
          nonce: "n".repeat(43),
          next: "/products",
          publicApiUrl: runtime.auth.publicApiUrl,
        },
        clock,
      );
      expect(started.ok).toBe(true);
      if (!started.ok) return;
      const requestToken = new URL(started.value.url).searchParams.get("request")!;

      const begin = await fetch(
        `${base}/learner-login/google?request=${requestToken}`,
        {
          redirect: "manual",
        },
      );
      expect(begin.status).toBe(302);
      const google = new URL(begin.headers.get("location")!);
      expect(google.hostname).toBe("accounts.google.com");
      expect(google.searchParams.get("prompt")).toBe("select_account");
      expect(google.searchParams.get("redirect_uri")).toBe(
        `${runtime.auth.publicApiUrl}/api/auth/callback/google`,
      );

      // Begin pins the request to this browser with a cookie on the API host.
      const requestCookie = begin.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith("courselit.learner_google_request="))
        ?.split(";", 1)[0];
      expect(requestCookie).toBe(`courselit.learner_google_request=${requestToken}`);

      // A CourseLit session someone already has, e.g. from an email code.
      const otp = await runtime.auth.auth.api.createVerificationOTP({
        body: { email: "bystander@example.com", type: "sign-in" },
      });
      const platform = await runtime.auth.auth.api.signInEmailOTP({
        body: { email: "bystander@example.com", otp, name: "Bystander" },
        asResponse: true,
      });
      const platformCookie = platform.headers.get("set-cookie")!.split(";", 1)[0]!;
      const bystanderAccounts = async () =>
        runtime.db
          .select({ id: schema.schoolAccounts.id })
          .from(schema.schoolAccounts)
          .innerJoin(schema.user, eq(schema.user.id, schema.schoolAccounts.userId))
          .where(eq(schema.user.email, "bystander@example.com"));

      // A link straight to the finish URL, opened in a browser that never
      // began this sign-in, admits nobody, however signed in it is.
      const hijack = await fetch(
        `${base}/learner-login/google/finish?request=${requestToken}`,
        { redirect: "manual", headers: { cookie: platformCookie } },
      );
      expect(hijack.status).toBe(400);
      expect(await bystanderAccounts()).toHaveLength(0);

      // In the browser that began it, a session older than the request (one
      // that wasn't made by this Google sign-in) doesn't count either.
      const later = freezeRuntimeClock(new Date("2099-01-01T00:00:00.000Z"));
      const laterStart = await startLearnerGoogleSignIn(
        runtime.db,
        {
          schoolPublicId: world.schoolA.publicId,
          host: "school-a.localhost:3001",
          nonce: "m".repeat(43),
          publicApiUrl: runtime.auth.publicApiUrl,
        },
        later,
      );
      expect(laterStart.ok).toBe(true);
      if (!laterStart.ok) return;
      const laterToken = new URL(laterStart.value.url).searchParams.get("request")!;
      const stale = await fetch(
        `${base}/learner-login/google/finish?request=${laterToken}`,
        {
          redirect: "manual",
          headers: {
            cookie: `${platformCookie}; courselit.learner_google_request=${laterToken}`,
          },
        },
      );
      expect(stale.status).toBe(302);
      expect(new URL(stale.headers.get("location")!).pathname).toBe("/login");
      expect(await bystanderAccounts()).toHaveLength(0);

      // Coming back without a Google session lands on the school's login page.
      const failed = await fetch(
        `${base}/learner-login/google/finish?request=${requestToken}&error=1`,
        { redirect: "manual", headers: { cookie: requestCookie! } },
      );
      expect(failed.status).toBe(302);
      const failure = new URL(failed.headers.get("location")!);
      expect(failure.origin).toBe("http://school-a.localhost:3001");
      expect(failure.pathname).toBe("/login");
      expect(failure.searchParams.get("error")).toBe("google");
      expect(failure.searchParams.get("next")).toBe("/products");

      const unknown = await fetch(`${base}/learner-login/google?request=nope`, {
        redirect: "manual",
      });
      expect(unknown.status).toBe(400);
    } finally {
      server.close();
      await runtime.close();
      if (savedEnv.id === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = savedEnv.id;
      if (savedEnv.secret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = savedEnv.secret;
    }
  });
});

describe("learnerNameIsPlaceholder", () => {
  it("is true for the name made from the email address, or no name", () => {
    expect(learnerNameIsPlaceholder("ada", "Ada@Example.com")).toBe(true);
    expect(learnerNameIsPlaceholder("  ", "ada@example.com")).toBe(true);
  });

  it("is false once the learner has a name of their own", () => {
    expect(learnerNameIsPlaceholder("Ada Lovelace", "ada@example.com")).toBe(false);
  });
});

describe("learner session lookup", () => {
  it("reports a database failure instead of calling the learner signed out", async () => {
    const failing = {
      select() {
        throw new Error("database unavailable");
      },
    } as unknown as Parameters<typeof authenticateLearner>[0];
    const clock = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    await expect(
      authenticateLearner(failing, { cookie: "courselit.learner.session=token" }, clock),
    ).rejects.toThrow("database unavailable");
    expect(await authenticateLearner(failing, {}, clock)).toEqual({ kind: "absent" });
  });
});

describe("learner Google sign-in failures", () => {
  it("names the refusal on the school's login page, and only a known one", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      await runtime.db.insert(schema.schoolLoginRequests).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        requestDigest: digestToken("request"),
        returnOrigin: "http://school-a.localhost:3001",
        nextPath: "/dashboard",
        nonceDigest: "digest",
        createdAt: clock.now(),
        expiresAt: clock.now(),
      });
      const reasonFor = async (reason?: string) =>
        new URL(
          (await learnerGoogleFailureUrl(runtime.db, "request", reason))!,
        ).searchParams.get("reason");
      for (const reason of [
        "account_deactivated",
        "sso_required",
        "sso_unavailable",
        "sign_in_method_disabled",
      ]) {
        expect(await reasonFor(reason)).toBe(reason);
      }
      expect(await reasonFor("sign_in_request_expired")).toBeNull();
      expect(await reasonFor()).toBeNull();
    } finally {
      await runtime.close();
    }
  });
});
