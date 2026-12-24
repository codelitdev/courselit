import { describe, expect, it } from "bun:test";
import { TextRenderer } from "@frontlit/text-editor";
import { renderToStaticMarkup } from "react-dom/server";
import {
  communityContentForReaders,
  communityContentText,
} from "@/lib/community-mentions";

const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const paragraph = (text: string, marks?: unknown) => ({
  type: "paragraph",
  content: [{ type: "text", text, ...(marks ? { marks } : {}) }],
});
const html = (value: string, options?: { textOnly?: boolean }) =>
  renderToStaticMarkup(
    <TextRenderer json={communityContentForReaders(value, [], options)!} />,
  );
const image = {
  type: "image",
  attrs: { src: "https://cdn.example/a.png", alt: "Chart" },
};

describe("community content as readers see it", () => {
  it("draws stored posts as before, images and older blocks included", () => {
    const stored = [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Title" }],
      },
      paragraph("Docs", [{ type: "link", attrs: { href: "https://a.example/x" } }]),
      {
        type: "codeBlock",
        attrs: { language: "js" },
        content: [{ type: "text", text: "x" }],
      },
      image,
    ];
    expect(html(doc(...stored))).toBe(
      renderToStaticMarkup(<TextRenderer json={{ type: "doc", content: stored }} />),
    );
    expect(html(doc(...stored))).toContain("https://cdn.example/a.png");
  });

  it("draws the readable parts of a document with broken ones", () => {
    expect(html(doc(null, paragraph("@x", 5), paragraph("hello", {})))).toContain(
      "hello",
    );
  });

  it("links only to web, mail and site addresses", () => {
    const link = (href: string) =>
      html(doc(paragraph("go", [{ type: "link", attrs: { href } }])));
    expect(link("https://a.example/")).toContain('href="https://a.example/"');
    expect(link("mailto:a@a.example")).toContain("href=");
    expect(link("/dashboard")).toContain('href="/dashboard"');
    for (const href of [
      "javascript:alert(1)",
      "JaVa\tScript:alert(1)",
      "data:text/html,x",
    ]) {
      expect(link(href)).not.toContain("href=");
    }
  });

  it("shows direct messages without images", () => {
    const value = doc(paragraph("hi"), {
      type: "blockquote",
      content: [image, paragraph("yo")],
    });
    expect(html(value, { textOnly: true })).not.toContain("<img");
    expect(html(value, { textOnly: true })).toContain("yo");
    expect(html(value)).toContain("<img");
  });

  it("has plain text for a document that can't be drawn", () => {
    expect(
      communityContentText(doc({ type: "made-up", content: [paragraph("hello")] })),
    ).toBe("hello");
    expect(communityContentText("just text")).toBe("just text");
  });
});
