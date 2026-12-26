import { afterEach, describe, expect, it } from "bun:test";
import { requestEmailCode, verifyEmailCode } from "./learner-sign-in";
import { ENGLISH_AUTH_TEXT, isSsoRequired, SignInRefusedError } from "./login-methods";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("requestEmailCode", () => {
  it("says so when the school's single sign-on isn't available, and keeps the email form", async () => {
    globalThis.fetch = (async () =>
      Response.json(
        { code: "forbidden", details: { reason: "sso_unavailable" } },
        { status: 403 },
      )) as unknown as typeof fetch;
    const error = await requestEmailCode("someone@acme.com").catch((caught) => caught);
    expect(error).toBeInstanceOf(SignInRefusedError);
    expect(error.message).toBe(ENGLISH_AUTH_TEXT.ssoUnavailable);
    expect(isSsoRequired(error)).toBe(false);
  });
});

describe("verifyEmailCode", () => {
  const messageFor = async (reason: string) => {
    globalThis.fetch = (async () =>
      Response.json(
        { code: "unauthenticated", details: { reason } },
        { status: 401 },
      )) as unknown as typeof fetch;
    const error = await verifyEmailCode("someone@acme.com", "123456").catch(
      (caught) => caught,
    );
    return (error as Error).message;
  };

  it("tells a deactivated learner to contact the school", async () => {
    expect(await messageFor("account_deactivated")).toBe(
      ENGLISH_AUTH_TEXT.accountDeactivated,
    );
  });

  it("calls any other refused code invalid or expired", async () => {
    expect(await messageFor("invalid_code")).toBe(ENGLISH_AUTH_TEXT.invalidCode);
  });
});
