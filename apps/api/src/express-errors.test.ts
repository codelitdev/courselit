import { describe, expect, it } from "bun:test";
import type { CaptureClient } from "@codelitdev/observability";
import { createExpressApp, isBodyTooLarge } from "./express-app.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createCourseLitObservability } from "./telemetry.js";

describe("express error reporting", () => {
  it("answers a malformed body with 400 without reporting a server error", async () => {
    const exceptions: unknown[] = [];
    const client: CaptureClient = {
      capture: () => {},
      captureException: (error) => exceptions.push(error),
      shutdown: async () => {},
    };
    const runtime = await createPgliteRuntime({
      clock: freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z")),
      observability: createCourseLitObservability(
        "courselit-api",
        { POSTHOG_API_KEY: "phc_test", LOG_LEVEL: "silent" },
        { client },
      ),
    });
    const app = createExpressApp(runtime);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("listen_failed");
      const response = await fetch(`http://127.0.0.1:${address.port}/v1/schools`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad json",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "validation_failed" });

      // An oversized body is the client's mistake too, not a 500 (#1042).
      const huge = await fetch(`http://127.0.0.1:${address.port}/v1/schools`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "x".repeat(200_000) }),
      });
      expect(huge.status).toBe(413);
      expect(await huge.json()).toMatchObject({
        code: "validation_failed",
        details: { reason: "body_too_large" },
      });

      // Sign-in requests have the same limit, however they send the body.
      const auth = `http://127.0.0.1:${address.port}/api/auth/sign-in/email`;
      const signIn = (password: string, stream = false) => {
        const body = JSON.stringify({ email: "nobody@example.com", password });
        return fetch(auth, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
          },
          body: stream ? new Blob([body]).stream() : body,
        });
      };
      for (const stream of [false, true]) {
        const tooLarge = await signIn("x".repeat(200_000), stream);
        expect(tooLarge.status).toBe(413);
        expect(await tooLarge.json()).toMatchObject({
          details: { reason: "body_too_large" },
        });
      }
      // A normal one still arrives whole: the body passes its checks.
      const normal = await signIn("wrong-password-1");
      expect(await normal.json()).toMatchObject({
        code: "EMAIL_PASSWORD_DISABLED",
      });
      // So does one with an empty body.
      const signOut = await fetch(auth.replace("sign-in/email", "sign-out"), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: "",
      });
      expect(signOut.status).toBeLessThan(500);
      expect(exceptions).toHaveLength(0);
    } finally {
      server.close();
      await runtime.close();
    }
  });
});

describe("isBodyTooLarge", () => {
  it("recognizes body-parser's too-large error only", () => {
    expect(isBodyTooLarge({ type: "entity.too.large", status: 413 })).toBe(true);
    expect(isBodyTooLarge(new SyntaxError("Unexpected token"))).toBe(false);
    expect(isBodyTooLarge(null)).toBe(false);
  });
});
