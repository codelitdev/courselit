import { describe, expect, it } from "bun:test";
import {
  deleteSequence,
  sequenceDeleteDescription,
  sequenceDeleteErrorMessage,
} from "./sequence-delete";

describe("sequenceDeleteDescription", () => {
  it("says that an active sequence stops, and for how many contacts", () => {
    expect(
      sequenceDeleteDescription({ status: "active", entrantsCount: 3 }),
    ).toStartWith("This sequence is active, and 3 contacts are in it now.");
    expect(sequenceDeleteDescription({ status: "active", entrantsCount: 1 })).toContain(
      "1 contact is in it now",
    );
    expect(sequenceDeleteDescription({ status: "active" })).toContain("0 contacts are");
  });

  it("mentions contacts still in a paused sequence, and nothing for an empty draft", () => {
    expect(
      sequenceDeleteDescription({ status: "paused", entrantsCount: 2 }),
    ).toStartWith("This sequence isn't active, and 2 contacts are in it now.");
    expect(sequenceDeleteDescription({ status: "draft" })).toStartWith(
      "This will permanently delete",
    );
  });
});

describe("deleteSequence", () => {
  const run = async (status: string, pauseStatus = 200, deleteStatus = 204) => {
    const calls: string[] = [];
    const result = await deleteSequence(
      async (method, path) => {
        calls.push(`${method} ${path}`);
        return new Response(null, {
          status: method === "POST" ? pauseStatus : deleteStatus,
        });
      },
      "seq/1",
      status,
    );
    return { calls, ok: result.response.ok, paused: result.paused };
  };

  it("pauses an active sequence first, and only an active one", async () => {
    expect(await run("active")).toEqual({
      calls: ["POST seq%2F1/pause", "DELETE seq%2F1"],
      ok: true,
      paused: true,
    });
    expect(await run("draft")).toEqual({
      calls: ["DELETE seq%2F1"],
      ok: true,
      paused: false,
    });
  });

  it("answers with the refusal when it couldn't be paused or deleted", async () => {
    expect(await run("active", 500, 409)).toMatchObject({ ok: false, paused: false });
    expect(await run("active", 200, 500)).toMatchObject({ ok: false, paused: true });
  });

  it("explains a sequence that is still active", () => {
    expect(sequenceDeleteErrorMessage("sequence_active")).toContain("Pause it");
    expect(sequenceDeleteErrorMessage("Something else")).toBe("Something else");
  });
});
