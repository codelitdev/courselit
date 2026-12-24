import { describe, expect, it } from "bun:test";
import {
  communityDocText,
  communityImageUrls,
  isWellFormedCommunityContent,
  readCommunityDoc,
} from "./community-content.js";
import { extractMentionIds, renderMentions } from "./community-mentions.js";

const text = (value: string, extra: object = {}) => ({
  type: "text",
  text: value,
  ...extra,
});
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });

/** Everything the editors have ever stored: older posts hold more node types. */
const stored = [
  { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
  paragraph(
    text("Bold", {
      marks: [
        { type: "bold" },
        { type: "link", attrs: { href: "https://a.example", target: null } },
      ],
    }),
    { type: "hardBreak" },
  ),
  { type: "paragraph" },
  { type: "image", attrs: { src: "https://cdn.example/a.png", alt: null } },
  {
    type: "bulletList",
    content: [{ type: "listItem", content: [paragraph(text("One"))] }],
  },
  { type: "codeBlock", attrs: { language: null }, content: [text("x = 1")] },
  { type: "horizontalRule" },
];

const malformed = {
  "an empty node": doc(paragraph(text("x")), null),
  "marks that are not a list": doc(paragraph(text("@x", { marks: {} }))),
  "a number as marks": doc(paragraph(text("@x", { marks: 5 }))),
  "an empty mark": doc(paragraph(text("@x", { marks: [null] }))),
  "a node without a type": doc({ content: [text("x")] }),
  "content that is not a list": doc(
    { type: "paragraph", content: "x" },
    paragraph(text("x")),
  ),
  "attributes that are not an object": doc({
    type: "heading",
    attrs: 3,
    content: [text("x")],
  }),
  "text that is not a string": doc(paragraph({ type: "text", text: 4 }, text("x"))),
};

describe("community content", () => {
  it("accepts plain text and every document the editors store", () => {
    for (const content of ["Hello", "{not json", '{"a":1}', doc(...stored)]) {
      expect(isWellFormedCommunityContent(content)).toBe(true);
    }
    expect(readCommunityDoc("Hello")).toBeNull();
    expect(readCommunityDoc(doc(...stored))).toEqual({
      type: "doc",
      content: stored,
    } as never);
  });

  for (const [name, content] of Object.entries(malformed)) {
    it(`refuses ${name}, and reads the rest of the document`, () => {
      expect(isWellFormedCommunityContent(content)).toBe(false);
      const read = readCommunityDoc(content)!;
      expect(isWellFormedCommunityContent(JSON.stringify(read))).toBe(true);
      expect(() => extractMentionIds(content)).not.toThrow();
      expect(() => renderMentions(JSON.parse(content), [])).not.toThrow();
    });
  }

  it("keeps the addresses of older blocks only where they can be opened", () => {
    const url = (type: string, name: string, value: string) =>
      readCommunityDoc(doc({ type, attrs: { [name]: value } }))!.content[0]!.attrs![
        name
      ];
    for (const [type, name] of [
      ["button", "href"],
      ["card", "href"],
      ["webPreview", "url"],
    ]) {
      for (const good of ["https://a.example/x", "/products", "mailto:a@a.example"]) {
        expect(url(type!, name!, good)).toBe(good);
      }
      for (const bad of [
        "javascript:alert(1)",
        " javascript:x",
        "data:text/html,x",
        "//a.example",
      ]) {
        expect(url(type!, name!, bad)).toBeNull();
      }
    }
    expect(url("h5p", "src", "https://acme.h5p.com/content/1/embed")).toStartWith(
      "https://acme",
    );
    expect(url("h5p", "src", "https://h5p.com.a.example/x")).toBeNull();
  });

  it("limits nesting", () => {
    const nest = (levels: number) => {
      let node: unknown = paragraph(text("x"));
      for (let level = 0; level < levels; level += 1)
        node = { type: "blockquote", content: [node] };
      return doc(node);
    };
    expect(isWellFormedCommunityContent(nest(20))).toBe(true);
    expect(isWellFormedCommunityContent(nest(80))).toBe(false);
  });

  it("gives a document's text and the addresses of its images", () => {
    expect(
      communityDocText(
        readCommunityDoc(doc(paragraph(text("One")), paragraph(text("Two"))))!,
      ),
    ).toBe("One\nTwo");
    expect(communityImageUrls(doc(...stored))).toEqual(["https://cdn.example/a.png"]);
    expect(communityImageUrls("https://cdn.example/a.png")).toEqual([]);
  });
});
