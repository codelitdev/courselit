import { describe, expect, it } from "bun:test";
import {
  emptyPollDraft,
  pollDraftBody,
  pollDraftProblem,
  pollSelection,
  withoutPollOption,
  withPollOption,
} from "./community-polls";

describe("the composer's poll", () => {
  it("starts with two options and keeps between 2 and 10", () => {
    const draft = emptyPollDraft();
    expect(draft.options).toEqual(["", ""]);
    expect(withoutPollOption(draft, 0).options).toHaveLength(2);
    let many = draft;
    for (let i = 0; i < 12; i += 1) many = withPollOption(many);
    expect(many.options).toHaveLength(10);
    expect(withoutPollOption(withPollOption(draft), 1).options).toHaveLength(2);
  });

  it("says what is missing before it can be posted", () => {
    const now = new Date("2026-03-04T00:00:00Z");
    expect(pollDraftProblem(emptyPollDraft(), now)).toBe("too_few_options");
    const ready = { ...emptyPollDraft(), options: ["Mon", "Tue"] };
    expect(pollDraftProblem(ready, now)).toBeNull();
    expect(pollDraftProblem({ ...ready, options: ["Mon", "mon"] }, now)).toBe(
      "duplicate_options",
    );
    expect(pollDraftProblem({ ...ready, endsAt: "2026-03-01T10:00" }, now)).toBe(
      "poll_ends_in_past",
    );
  });

  it("sends trimmed options, no blank question and the end as UTC", () => {
    const body = pollDraftBody({
      question: "  ",
      options: [" Mon ", "", "Tue"],
      multipleChoice: true,
      endsAt: "",
    });
    expect(body).toEqual({
      options: ["Mon", "Tue"],
      multipleChoice: true,
      endsAt: null,
    });
    expect(
      pollDraftBody({ ...emptyPollDraft(), endsAt: "2026-03-05T10:00" }).endsAt,
    ).toMatch(/^2026-03-0[45]T/);
  });

  it("picks one option, or toggles them in a multiple-choice poll", () => {
    expect(pollSelection(["a"], "b", false)).toEqual(["b"]);
    expect(pollSelection(["a"], "b", true)).toEqual(["a", "b"]);
    expect(pollSelection(["a", "b"], "a", true)).toEqual(["b"]);
  });
});
