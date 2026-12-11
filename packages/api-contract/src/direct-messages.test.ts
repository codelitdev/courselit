import { describe, expect, it } from "bun:test";
import { directMessagePreview } from "./direct-messages.js";

const doc = (...paragraphs: string[]) =>
  JSON.stringify({
    type: "doc",
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  });

describe("directMessagePreview", () => {
  it("puts a rich-text message's paragraphs on one line", () => {
    expect(directMessagePreview(doc("Hello there", "How are you?"))).toBe(
      "Hello there How are you?",
    );
  });

  it("keeps plain text and squeezes its whitespace", () => {
    expect(directMessagePreview("  Hi\n\nBob  ")).toBe("Hi Bob");
  });

  it("shortens long messages with an ellipsis", () => {
    const preview = directMessagePreview("a".repeat(200), 10);
    expect(preview).toHaveLength(10);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("is empty for a document without text", () => {
    expect(directMessagePreview(doc(""))).toBe("");
  });
});
