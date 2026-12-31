import { afterEach, expect, test } from "bun:test";
import {
  fetchMarketingPreference,
  MARKETING_SAVE_ERROR,
  saveMarketingPreference,
} from "./marketing-preference";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const answerWith = (status: number, body: unknown) => {
  const calls: RequestInit[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    calls.push(init ?? {});
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  return calls;
};

test("saves only the answer", async () => {
  const saved = { available: true, answered: true, subscribed: true };
  const calls = answerWith(200, saved);
  expect(await saveMarketingPreference(true)).toEqual(saved);
  expect(calls[0]).toMatchObject({ method: "PUT", body: '{"subscribed":true}' });
});

test("says when an answer wasn't saved, and when to try again", async () => {
  answerWith(409, { details: { reason: "mail_unavailable" } });
  await expect(saveMarketingPreference(true)).rejects.toThrow(MARKETING_SAVE_ERROR);
  answerWith(429, { details: { retryAfterSeconds: 600 } });
  await expect(saveMarketingPreference(true)).rejects.toThrow(/10 minutes/);
  globalThis.fetch = (() =>
    Promise.reject(new Error("offline"))) as unknown as typeof fetch;
  await expect(saveMarketingPreference(false)).rejects.toThrow(MARKETING_SAVE_ERROR);
});

test("asks nothing when the preference can't be read", async () => {
  answerWith(500, {});
  expect(await fetchMarketingPreference()).toBeNull();
});
