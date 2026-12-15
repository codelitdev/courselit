import { afterEach, describe, expect, it } from "bun:test";
import { createAdminAuth } from "./auth/better-auth.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import {
  assertStaffSignUpAllowed,
  blockDisposableSignUps,
  DISPOSABLE_EMAIL_MESSAGE,
} from "./signup-guard.js";

describe("assertStaffSignUpAllowed", () => {
  it("refuses disposable domains unless turned off", () => {
    expect(() => assertStaffSignUpAllowed("owner@mailinator.com", {})).toThrow(
      DISPOSABLE_EMAIL_MESSAGE,
    );
    expect(() => assertStaffSignUpAllowed("owner@example.com", {})).not.toThrow();
    expect(() => assertStaffSignUpAllowed("owner@gmail.com", {})).not.toThrow();
    expect(() =>
      assertStaffSignUpAllowed("owner@mailinator.com", {
        SIGNUP_BLOCK_DISPOSABLE: "false",
      }),
    ).not.toThrow();
    expect(blockDisposableSignUps({ SIGNUP_BLOCK_DISPOSABLE: " FALSE " })).toBe(false);
    expect(blockDisposableSignUps({ SIGNUP_BLOCK_DISPOSABLE: "true" })).toBe(true);
  });
});

describe("staff sign-up with a disposable email", () => {
  const saved = process.env.SIGNUP_BLOCK_DISPOSABLE;
  afterEach(() => {
    if (saved === undefined) delete process.env.SIGNUP_BLOCK_DISPOSABLE;
    else process.env.SIGNUP_BLOCK_DISPOSABLE = saved;
  });

  it("refuses a new account before sending a code, but lets existing staff in", async () => {
    delete process.env.SIGNUP_BLOCK_DISPOSABLE;
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const { auth } = createAdminAuth({
        db: runtime.db,
        publicApiUrl: "http://127.0.0.1:4999",
        secret: "test-secret-that-is-at-least-thirty-two-characters",
      });
      const send = (email: string) =>
        auth.handler(
          new Request(
            "http://127.0.0.1:4999/api/auth/email-otp/send-verification-otp",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "http://127.0.0.1:4999",
              },
              body: JSON.stringify({ email, type: "sign-in" }),
            },
          ),
        );

      const refused = await send("New@Mailinator.com");
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        code: "DISPOSABLE_EMAIL",
        message: DISPOSABLE_EMAIL_MESSAGE,
      });
      expect((await send("new@example.com")).status).toBe(200);

      // Someone who already has an account on such a domain keeps access.
      const now = clock.now();
      await runtime.db.insert(schema.user).values({
        id: "existing-disposable-user",
        name: "Existing",
        email: "existing@mailinator.com",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      expect((await send("existing@mailinator.com")).status).toBe(200);

      // Sign-ups that skip the code endpoints (Google) hit the user hook.
      const context = await auth.$context;
      await expect(
        context.internalAdapter.createUser(
          {
            email: "google@mailinator.com",
            name: "Google",
            emailVerified: true,
          },
          { method: "oauth" },
        ),
      ).rejects.toThrow(DISPOSABLE_EMAIL_MESSAGE);

      process.env.SIGNUP_BLOCK_DISPOSABLE = "false";
      expect((await send("other@mailinator.com")).status).toBe(200);
    } finally {
      await runtime.close();
    }
  }, 60_000);
});
