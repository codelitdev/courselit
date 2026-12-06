import { afterEach, describe, expect, it } from "bun:test";
import {
  linkCookieConsentDecisions,
  recordCookieConsentDecision,
} from "./cookie-consent-log";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const consentId = "6f1c2a8e-3b4d-4c5e-9f60-718293a4b5c6";

describe("the consent log calls", () => {
  it("posts the decision to the learner site route", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const ok = await recordCookieConsentDecision({
      consentId,
      revision: 2,
      categories: ["analytics"],
      action: "custom",
    });
    expect(ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/v1/learner/site/cookie-consent");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      consentId,
      revision: 2,
      categories: ["analytics"],
      action: "custom",
    });
  });

  it("never throws, so the log can't break the site", async () => {
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(
      await recordCookieConsentDecision({
        consentId,
        revision: 1,
        categories: [],
        action: "reject_all",
      }),
    ).toBe(false);
    expect(await linkCookieConsentDecisions(consentId)).toBe(0);
  });

  it("links with the consent id and reports how many entries were claimed", async () => {
    let sent: unknown;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return Response.json({ linked: 2 });
    }) as unknown as typeof fetch;
    expect(await linkCookieConsentDecisions(consentId)).toBe(2);
    expect(sent).toEqual({ consentId });
  });
});
