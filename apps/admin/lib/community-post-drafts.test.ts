import { describe, expect, it } from "bun:test";
import {
  type CommunityPostDraft,
  draftContentBody,
  draftErrorMessage,
  draftPollError,
  emptyDraftPoll,
  draftFailureMessage,
  draftFormIsComplete,
  draftScheduleBody,
  draftToForm,
  emptyDraftForm,
  formatDraftSchedule,
} from "./community-post-drafts";

const NOW = new Date("2026-03-10T12:00:00.000Z");

const draft: CommunityPostDraft = {
  id: "cpd_1",
  spaceId: "spc_1",
  spaceName: "Prompts",
  author: { id: "cnt_1", name: "Owner" },
  title: "Weekly prompt",
  content: "Hello",
  mediaIds: [],
  gifUrls: [],
  videoUrls: [],
  poll: null,
  status: "scheduled",
  scheduledAt: "2026-03-16T08:00:00.000Z",
  timeZone: "Europe/Berlin",
  repeat: "weekly",
  failureReason: null,
  lastPublishedPostId: null,
  lastPublishedAt: null,
  createdAt: "2026-03-10T00:00:00.000Z",
  updatedAt: "2026-03-10T00:00:00.000Z",
};

describe("community post draft forms", () => {
  it("starts as a draft with a schedule ready for tomorrow at 9:00", () => {
    expect(emptyDraftForm("spc_1", "Europe/Berlin", NOW)).toEqual({
      spaceId: "spc_1",
      title: "",
      content: "",
      when: "draft",
      scheduledAt: "2026-03-11T09:00",
      timeZone: "Europe/Berlin",
      repeat: "none",
      poll: null,
    });
  });

  it("sends the poll, or null to remove it, and checks it first", () => {
    const form = {
      ...emptyDraftForm("spc_1", "UTC", NOW),
      title: " Hi ",
      poll: { ...emptyDraftPoll(), options: [" Yes ", "No", ""], durationDays: "3" },
    };
    expect(draftContentBody(form)).toEqual({
      spaceId: "spc_1",
      title: "Hi",
      content: "",
      poll: { options: ["Yes", "No"], multipleChoice: false, durationDays: 3 },
    });
    expect(draftContentBody({ ...form, poll: null }).poll).toBeNull();
    expect(draftPollError(form.poll)).toBeNull();
    expect(draftPollError(emptyDraftPoll())).toBe("Fill in at least 2 poll options.");
    expect(draftPollError({ ...form.poll, durationDays: "0" })).toMatch(/1 to 90 days/);
    expect(draftPollError(null)).toBeNull();
    expect(
      draftToForm(
        { ...draft, poll: { question: "Q?", options: ["A", "B"], durationDays: 2 } },
        "UTC",
        NOW,
      ).poll,
    ).toEqual({
      question: "Q?",
      options: ["A", "B"],
      multipleChoice: false,
      durationDays: "2",
    });
  });

  it("shows a scheduled post's time in its own zone", () => {
    expect(draftToForm(draft, "UTC", NOW)).toMatchObject({
      when: "schedule",
      scheduledAt: "2026-03-16T09:00",
      timeZone: "Europe/Berlin",
      repeat: "weekly",
    });
    const plain = draftToForm(
      { ...draft, status: "draft", scheduledAt: null, timeZone: null, repeat: "none" },
      "America/New_York",
      NOW,
    );
    expect(plain).toMatchObject({ when: "draft", timeZone: "America/New_York" });
  });

  it("turns the wall-clock time into a future UTC instant", () => {
    const form = {
      ...emptyDraftForm("spc_1", "Europe/Berlin", NOW),
      scheduledAt: "2026-03-16T09:00",
    };
    expect(draftScheduleBody(form, NOW)).toEqual({
      ok: true,
      body: {
        scheduledAt: "2026-03-16T08:00:00.000Z",
        timeZone: "Europe/Berlin",
        repeat: "none",
      },
    });
    expect(
      draftScheduleBody({ ...form, scheduledAt: "2026-03-01T09:00" }, NOW),
    ).toEqual({
      ok: false,
      error: "Pick a time in the future.",
    });
    expect(draftScheduleBody({ ...form, scheduledAt: "" }, NOW).ok).toBe(false);
    expect(draftScheduleBody({ ...form, timeZone: "Mars/Olympus" }, NOW).ok).toBe(
      false,
    );
  });

  it("needs a space, a title and text to publish", () => {
    expect(draftFormIsComplete({ spaceId: "spc_1", title: "Hi" }, true)).toBe(true);
    expect(draftFormIsComplete({ spaceId: "", title: "Hi" }, true)).toBe(false);
    expect(draftFormIsComplete({ spaceId: "spc_1", title: "  " }, true)).toBe(false);
    expect(draftFormIsComplete({ spaceId: "spc_1", title: "Hi" }, false)).toBe(false);
  });

  it("describes schedules, failures and errors", () => {
    expect(formatDraftSchedule(draft, "en-US")).toBe(
      "Mon, Mar 16, 2026, 9:00 AM GMT+1, then every week",
    );
    expect(formatDraftSchedule({ ...draft, scheduledAt: null })).toBeNull();
    expect(draftFailureMessage("space_deleted")).toContain("space was deleted");
    expect(draftFailureMessage(null)).toBeNull();
    expect(draftErrorMessage("scheduled_in_past")).toBe("Pick a time in the future.");
    expect(draftErrorMessage("other")).toBeNull();
  });
});
