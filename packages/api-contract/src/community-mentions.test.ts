import { describe, expect, it } from "bun:test";
import {
  extractMentionIds,
  MAX_MENTIONS_PER_CONTENT,
  type MentionDoc,
  mentionHref,
  mentionProfileIdFromHref,
  mentionTextNode,
  plainTextMentionDoc,
  renderMentions,
} from "./community-mentions.js";

function doc(...content: MentionDoc["content"]): MentionDoc {
  return { type: "doc", content: [{ type: "paragraph", content }] };
}

describe("mention links", () => {
  it("round-trips a profile id through the href", () => {
    expect(mentionHref("acc_123")).toBe("/dashboard/members/acc_123");
    expect(mentionProfileIdFromHref("/dashboard/members/acc_123")).toBe("acc_123");
    expect(mentionProfileIdFromHref("/dashboard/members/acc_123/x")).toBeNull();
    expect(
      mentionProfileIdFromHref("https://evil.test/dashboard/members/a"),
    ).toBeNull();
    expect(mentionProfileIdFromHref("/dashboard/members/a%20b")).toBeNull();
    expect(mentionProfileIdFromHref(undefined)).toBeNull();
  });
});

describe("extractMentionIds", () => {
  it("reads mention links from rich text, in order and without repeats", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi " },
            mentionTextNode({ id: "a", name: "Ann" }),
            mentionTextNode({ id: "b", name: "Ben" }),
            mentionTextNode({ id: "a", name: "Ann" }),
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [mentionTextNode({ id: "c", name: "Cy" })],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(extractMentionIds(content)).toEqual(["a", "b", "c"]);
  });

  it("ignores ordinary links, even to a profile, without the @", () => {
    const content = JSON.stringify(
      doc(
        {
          type: "text",
          text: "profile",
          marks: [{ type: "link", attrs: { href: "/dashboard/members/a" } }],
        },
        {
          type: "text",
          text: "@site",
          marks: [{ type: "link", attrs: { href: "https://x.test" } }],
        },
        { type: "text", text: "@plain" },
      ),
    );
    expect(extractMentionIds(content)).toEqual([]);
  });

  it("reads @[Name](id) tokens from plain text", () => {
    expect(extractMentionIds("Hey @[Ann Lee](a) and @[Ben](b-2), @[Ann](a)")).toEqual([
      "a",
      "b-2",
    ]);
    expect(extractMentionIds("mail me at ann@example.com")).toEqual([]);
    expect(extractMentionIds("")).toEqual([]);
    expect(extractMentionIds(null)).toEqual([]);
  });

  it("caps how many mentions one post or comment can carry", () => {
    const many = Array.from({ length: 30 }, (_, i) => `@[P${i}](p${i})`).join(" ");
    expect(extractMentionIds(many)).toHaveLength(MAX_MENTIONS_PER_CONTENT);
  });
});

describe("renderMentions", () => {
  const content = doc(
    { type: "text", text: "Thanks " },
    mentionTextNode({ id: "a", name: "Old Name" }),
    { type: "text", text: " and " },
    mentionTextNode({ id: "b", name: "Ben" }),
    { type: "text", text: " and " },
    mentionTextNode({ id: "gone", name: "Gone Person" }),
  );

  it("shows current names, linked only when the profile is visible", () => {
    const rendered = renderMentions(content, [
      { id: "a", name: "New Name", profileVisible: true },
      { id: "b", name: "Ben", profileVisible: false },
    ]);
    const nodes = rendered.content[0]!.content!;
    expect(nodes[1]).toEqual({
      type: "text",
      text: "@New Name",
      marks: [
        { type: "bold" },
        { type: "link", attrs: { href: "/dashboard/members/a" } },
      ],
    });
    expect(nodes[3]).toEqual({ type: "text", text: "@Ben", marks: [{ type: "bold" }] });
    // Unknown to the API: the stored name, in bold, without a link.
    expect(nodes[5]).toEqual({
      type: "text",
      text: "@Gone Person",
      marks: [{ type: "bold" }],
    });
    expect(nodes[0]).toEqual({ type: "text", text: "Thanks " });
  });

  it("leaves the stored document unchanged", () => {
    const before = JSON.stringify(content);
    renderMentions(content, [{ id: "a", name: "X", profileVisible: true }]);
    expect(JSON.stringify(content)).toBe(before);
  });
});

describe("plainTextMentionDoc", () => {
  it("turns tokens into mention links, one paragraph per line", () => {
    expect(plainTextMentionDoc("Hi @[Ann](a)!\nBye")).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi " },
            mentionTextNode({ id: "a", name: "Ann" }),
            { type: "text", text: "!" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Bye" }] },
      ],
    });
    expect(plainTextMentionDoc("no mentions here")).toBeNull();
  });
});
