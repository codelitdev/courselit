import { describe, expect, it } from "bun:test";
import { loadLearnerSession } from "./learner-session-load";
import { RequestError } from "./request-json";

/** Runs a load whose requests answer with `answers` in turn. */
async function load(...answers: unknown[]) {
  const waits: number[] = [];
  let requests = 0;
  const outcome = await loadLearnerSession(
    async () => {
      const answer = answers[Math.min(requests, answers.length - 1)];
      requests += 1;
      if (answer instanceof Error) throw answer;
      return answer as { id: string } | null;
    },
    {
      wait: async (ms) => {
        waits.push(ms);
      },
    },
  );
  return { outcome, requests, waits };
}

const failure = (status: number) => new RequestError("failed", status);
const learner = { id: "lrn_1" };

describe("loading the learner session", () => {
  it("signs in from the first answer", async () => {
    expect(await load(learner)).toEqual({
      outcome: { status: "signed_in", learner },
      requests: 1,
      waits: [],
    });
  });

  it("signs out at once when the API says there is no session", async () => {
    for (const status of [401, 403, 404]) {
      const { outcome, requests } = await load(failure(status));
      expect(outcome).toEqual({ status: "signed_out" });
      expect(requests).toBe(1);
    }
  });

  it("keeps the learner signed in through a brief failure", async () => {
    for (const brief of [failure(500), failure(502), failure(429), new TypeError("offline")]) {
      const { outcome, requests } = await load(brief, brief, learner);
      expect(outcome).toEqual({ status: "signed_in", learner });
      expect(requests).toBe(3);
    }
  });

  it("still signs out when the failure ends in a real 401", async () => {
    expect((await load(failure(503), failure(401))).outcome).toEqual({
      status: "signed_out",
    });
  });

  it("gives up after a few tries without calling the learner signed out", async () => {
    // An empty 200 is a broken answer, not a missing session.
    for (const lasting of [failure(503), null]) {
      const { outcome, requests, waits } = await load(lasting);
      expect(outcome).toEqual({ status: "unavailable" });
      expect(requests).toBe(4);
      expect(waits).toHaveLength(3);
      expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(7000);
    }
  });
});
