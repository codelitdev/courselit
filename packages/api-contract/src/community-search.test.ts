import { describe, expect, it } from "bun:test";
import {
  communitySearchHighlights,
  communitySearchSnippet,
  communitySearchTerms,
  communitySearchText,
} from "./community-search.js";

const doc = (...texts: string[]) =>
  JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: texts.map((text) => ({
          type: "text",
          text,
          marks: [{ type: "link", attrs: { href: "https://example.com/paragraph" } }],
        })),
      },
    ],
  });

describe("communitySearchText", () => {
  it("keeps only the text of an editor document", () => {
    expect(communitySearchText(doc("Hola señor", "¿cómo está?"))).toBe(
      "Hola señor ¿cómo está?",
    );
  });

  it("returns plain-text and malformed bodies as they are", () => {
    expect(communitySearchText("plain words")).toBe("plain words");
    expect(communitySearchText("{not json")).toBe("{not json");
    expect(communitySearchText("")).toBe("");
  });
});

describe("communitySearchTerms", () => {
  it("splits words and lower-cases them", () => {
    expect(communitySearchTerms("Unity  SHADERS")).toEqual(["unity", "shaders"]);
  });

  it("leaves out excluded words and `or`", () => {
    expect(communitySearchTerms('godot or unity -unreal -"game jam"')).toEqual([
      "godot",
      "unity",
    ]);
  });

  it("keeps the words of a quoted phrase", () => {
    expect(communitySearchTerms('"pixel art" tips')).toEqual(["pixel", "art", "tips"]);
  });

  it("ignores punctuation-only queries", () => {
    expect(communitySearchTerms("'\":&|!()")).toEqual([]);
  });

  it("keeps accented and non-Latin words", () => {
    expect(communitySearchTerms("Größe café Привет")).toEqual([
      "größe",
      "café",
      "привет",
    ]);
  });
});

describe("communitySearchSnippet", () => {
  const long = `${"intro ".repeat(40)}the shader trick is here ${"outro ".repeat(40)}`;

  it("returns short text whole", () => {
    expect(communitySearchSnippet("  a   short\nbody ", ["short"])).toBe(
      "a short body",
    );
  });

  it("centres a long text on the first match", () => {
    const snippet = communitySearchSnippet(long, ["shader"]);
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("the shader trick");
    expect(snippet.length).toBeLessThanOrEqual(202);
  });

  it("starts at the beginning without a match", () => {
    const snippet = communitySearchSnippet(long, ["missing"]);
    expect(snippet.startsWith("intro")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
  });

  it("matches word prefixes only", () => {
    const text = `${"x ".repeat(150)}preshade shaders`;
    expect(communitySearchSnippet(text, ["shade"])).toContain("preshade shaders");
    expect(communitySearchSnippet(text, ["shade"]).indexOf("shaders")).toBeGreaterThan(
      0,
    );
  });
});

describe("communitySearchHighlights", () => {
  it("marks the words that start with a term, ignoring case", () => {
    expect(communitySearchHighlights("Shaders and reshade SHADE", ["shade"])).toEqual([
      { text: "Shaders", match: true },
      { text: " and reshade ", match: false },
      { text: "SHADE", match: true },
    ]);
  });

  it("treats regular-expression characters literally", () => {
    expect(communitySearchHighlights("axb a.b", ["a.b"])).toEqual([
      { text: "axb ", match: false },
      { text: "a.b", match: true },
    ]);
    expect(communitySearchHighlights("(rocks)", ["()"])).toEqual([
      { text: "(rocks)", match: false },
    ]);
  });

  it("returns the text unmarked without terms", () => {
    expect(communitySearchHighlights("text", [])).toEqual([
      { text: "text", match: false },
    ]);
  });
});
