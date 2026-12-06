import { describe, expect, test } from "bun:test";
import {
  lastLiveSessionStart,
  lessonMarkdown,
  liveSessionPhase,
  liveSessionProvider,
  liveSessionStart,
  prepareLessonContent,
  stripLiveSessionLinks,
} from "./index.ts";

const session = (attrs: Record<string, unknown>) => ({
  type: "doc",
  content: [{ type: "liveSession", attrs }],
});

describe("Live session block", () => {
  test("round-trips through Markdown with a canonical start time", () => {
    const prepared = prepareLessonContent({
      markdown:
        'Bring questions.\n\n<LiveSession startsAt="2027-01-12T15:00Z" duration={90} url="https://zoom.us/j/123" />',
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.content.content?.[1]).toEqual({
      type: "liveSession",
      attrs: {
        startsAt: "2027-01-12T15:00:00.000Z",
        duration: 90,
        url: "https://zoom.us/j/123",
      },
    });
    const markdown = lessonMarkdown(prepared.content);
    expect(markdown).toContain(
      '<LiveSession startsAt="2027-01-12T15:00:00.000Z" duration={90} url="https://zoom.us/j/123" />',
    );
    const again = prepareLessonContent({ markdown: markdown ?? "" });
    expect(again.ok && again.content).toEqual(prepared.content);
  });

  test("defaults the duration to an hour", () => {
    const prepared = prepareLessonContent({
      markdown:
        '<LiveSession startsAt="2027-01-12T15:00:00Z" url="https://meet.google.com/abc-defg-hij" />',
    });
    expect(prepared.ok && prepared.content.content?.[0]?.attrs?.duration).toBe(60);
  });

  test("refuses a link that isn't https, a time without a zone and a bad duration", () => {
    for (const markdown of [
      '<LiveSession startsAt="2027-01-12T15:00:00Z" url="http://zoom.us/j/1" />',
      '<LiveSession startsAt="2027-01-12T15:00:00Z" url="javascript:alert(1)" />',
      '<LiveSession startsAt="2027-01-12 15:00" url="https://zoom.us/j/1" />',
      '<LiveSession startsAt="2027-01-12T15:00:00+05:30" url="https://zoom.us/j/1" />',
      '<LiveSession startsAt="2027-02-30T15:00:00Z" url="https://zoom.us/j/1" />',
      '<LiveSession startsAt="2027-01-12T24:00:00Z" url="https://zoom.us/j/1" />',
      '<LiveSession startsAt="2027-01-12T15:00:00Z" duration={2} url="https://zoom.us/j/1" />',
      '<LiveSession startsAt="2027-01-12T15:00:00Z" duration={90.5} url="https://zoom.us/j/1" />',
    ]) {
      expect(prepareLessonContent({ markdown }).ok).toBe(false);
    }
  });

  test("an empty block saves from the editor but blocks publishing", () => {
    const prepared = prepareLessonContent({
      content: session({ startsAt: null, duration: 60, url: null }),
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.incomplete.map((item) => item.fieldPath).sort()).toEqual([
      "content.content[0].attrs.startsAt",
      "content.content[0].attrs.url",
    ]);
  });

  test("Markdown must be complete", () => {
    expect(prepareLessonContent({ markdown: "<LiveSession duration={30} />" }).ok).toBe(
      false,
    );
  });

  test("stripLiveSessionLinks drops only the link", () => {
    const document = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
        {
          type: "liveSession",
          attrs: {
            startsAt: "2027-01-12T15:00:00.000Z",
            duration: 60,
            url: "https://zoom.us/j/1",
          },
        },
      ],
    };
    expect(stripLiveSessionLinks<unknown>(document)).toEqual({
      type: "doc",
      content: [
        document.content[0],
        {
          type: "liveSession",
          attrs: { startsAt: "2027-01-12T15:00:00.000Z", duration: 60, url: null },
        },
      ],
    });
    expect(document.content[1]?.attrs?.url).toBe("https://zoom.us/j/1");
  });

  test("liveSessionStart refuses a day or time that doesn't exist", () => {
    expect(liveSessionStart("2028-02-29T10:00:00Z")?.toISOString()).toBe(
      "2028-02-29T10:00:00.000Z",
    );
    expect(liveSessionStart("2027-01-12T15:00Z")?.toISOString()).toBe(
      "2027-01-12T15:00:00.000Z",
    );
    for (const value of [
      "2027-02-29T10:00:00Z",
      "2027-02-30T10:00:00Z",
      "2027-04-31T10:00:00Z",
      "2027-13-01T10:00:00Z",
      "2027-01-12T24:00:00Z",
      "2027-01-12T15:60:00Z",
    ]) {
      expect(liveSessionStart(value)).toBeNull();
    }
  });

  test("lastLiveSessionStart picks the latest valid start", () => {
    expect(lastLiveSessionStart({ type: "doc", content: [] })).toBeNull();
    expect(
      lastLiveSessionStart({
        type: "doc",
        content: [
          { type: "liveSession", attrs: { startsAt: "2027-01-14T15:00:00.000Z" } },
          { type: "liveSession", attrs: { startsAt: "not a time" } },
          { type: "liveSession", attrs: { startsAt: "2027-01-12T15:00:00.000Z" } },
        ],
      }),
    ).toEqual(new Date("2027-01-14T15:00:00.000Z"));
  });

  test("phase opens 15 minutes early and ends after the duration", () => {
    const start = new Date("2027-01-12T15:00:00Z");
    const at = (iso: string) => liveSessionPhase(start, 60, new Date(iso));
    expect(at("2027-01-12T14:44:59Z")).toBe("upcoming");
    expect(at("2027-01-12T14:45:00Z")).toBe("open");
    expect(at("2027-01-12T15:59:59Z")).toBe("open");
    expect(at("2027-01-12T16:00:00Z")).toBe("ended");
  });

  test("provider comes from the link's host", () => {
    expect(liveSessionProvider("https://us02web.zoom.us/j/1")).toBe("zoom");
    expect(liveSessionProvider("https://meet.google.com/abc")).toBe("meet");
    expect(liveSessionProvider("https://teams.microsoft.com/l/meetup-join/x")).toBe(
      "teams",
    );
    expect(liveSessionProvider("https://acme.webex.com/meet/x")).toBe("webex");
    expect(liveSessionProvider("https://zoom.us.evil.example/j/1")).toBe("other");
    expect(liveSessionProvider("https://whereby.com/room")).toBe("other");
  });
});
