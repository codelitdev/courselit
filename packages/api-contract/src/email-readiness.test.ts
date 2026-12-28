import { describe, expect, it } from "bun:test";
import { emailBodyProblem, emailReadinessProblem } from "./email-readiness.js";

const text = (content: string) => ({ blockType: "text", settings: { content } });
const footer = text("{{address}}\n\n[Unsubscribe]({{unsubscribe_link}})");
const body = (...blocks: unknown[]) => ({ content: blocks });

describe("emailBodyProblem", () => {
  it("flags the untouched Blank template body", () => {
    const blank = body(
      text("# Start writing here\n\nAdd your message, links, and call to action."),
      footer,
    );
    expect(emailBodyProblem(blank)).toBe("body_placeholder");
  });

  it("doesn't count footer, separator and spacer blocks as content", () => {
    const layout = ["separator", "spacer", "footer"].map((blockType) => ({ blockType, settings: {} }));
    const starter = text("# Start writing here\n\nAdd your message, links, and call to action.");
    for (const block of layout) {
      expect(emailBodyProblem(body(starter, block))).toBe("body_placeholder");
    }
    expect(emailBodyProblem(body(...layout))).toBe("body_empty");
    expect(emailBodyProblem(body(text("We launched."), ...layout))).toBeNull();
  });

  it("flags only the starter's lines, whatever their heading level, case or spacing", () => {
    expect(
      emailBodyProblem(
        body(text("## START WRITING HERE\n\n  add your message,  links, and call to action. ")),
      ),
    ).toBe("body_placeholder");
    expect(
      emailBodyProblem(
        body(text("# Start writing here"), text("Add your message, links, and call to action."), footer),
      ),
    ).toBe("body_placeholder");
  });

  it("accepts an email the creator wrote, even if a starter line is left in", () => {
    // An edited starter heading is the creator's own text.
    expect(
      emailBodyProblem(
        body(text("# Start writing here 2\n\nAdd your message, links, and call to action."), footer),
      ),
    ).toBeNull();
    // The starter heading kept above the creator's own words.
    expect(emailBodyProblem(body(text("# Start writing here\n\nOur next sprint starts Monday.")))).toBeNull();
    // Their own block after an untouched starter block.
    expect(
      emailBodyProblem(
        body(text("# Start writing here\n\nAdd your message, links, and call to action."), text("## Header 2\n\n- Orange")),
      ),
    ).toBeNull();
  });

  it("accepts a body the creator wrote", () => {
    expect(emailBodyProblem(body(text("# Big news\n\nWe launched."), footer))).toBeNull();
  });

  it("accepts non-text blocks as content", () => {
    expect(emailBodyProblem(body({ blockType: "image", settings: { src: "https://cdn.example/a.png" } }, footer))).toBeNull();
  });

  it("flags a body with no blocks, no body, or only the footer", () => {
    expect(emailBodyProblem(body())).toBe("body_empty");
    expect(emailBodyProblem(null)).toBe("body_empty");
    expect(emailBodyProblem(undefined)).toBe("body_empty");
    expect(emailBodyProblem({})).toBe("body_empty");
    expect(emailBodyProblem(body(text("  "), footer))).toBe("body_empty");
  });

  it("reads a body stored as a JSON string", () => {
    expect(emailBodyProblem(JSON.stringify(body(text("Real words"))))).toBeNull();
    expect(emailBodyProblem(JSON.stringify(body(text("Start writing here"))))).toBe(
      "body_placeholder",
    );
    expect(emailBodyProblem("not json")).toBe("body_empty");
  });

  it("ignores malformed blocks", () => {
    expect(emailBodyProblem(body(null, "x", text("Hello")))).toBeNull();
    expect(emailBodyProblem(body({ blockType: "text" }))).toBe("body_empty");
  });
});

describe("wrapped bodies", () => {
  it("looks through nested and stringified content", () => {
    const real = { content: [text("Real words")] };
    const stub = { content: [text("Start writing here")] };
    expect(emailBodyProblem({ content: JSON.stringify(real) })).toBeNull();
    expect(emailBodyProblem({ content: stub })).toBe("body_placeholder");
    expect(emailBodyProblem({ content: { content: { content: { content: [] } } } })).toBe(
      "body_empty",
    );
  });
});

describe("emailReadinessProblem", () => {
  const good = body(text("Hello"));
  it("requires a subject first", () => {
    expect(emailReadinessProblem({ subject: "", content: good })).toBe("subject_empty");
    expect(emailReadinessProblem({ subject: "   ", content: good })).toBe("subject_empty");
    expect(emailReadinessProblem({ content: good })).toBe("subject_empty");
    expect(emailReadinessProblem({ subject: "", content: body() })).toBe("subject_empty");
  });
  it("then checks the body", () => {
    expect(emailReadinessProblem({ subject: "Hi", content: body() })).toBe("body_empty");
    expect(emailReadinessProblem({ subject: "Hi", content: good })).toBeNull();
  });
});

describe("starter template text and links", () => {
  const link = (url: unknown) => ({ blockType: "link", settings: { text: "Claim your spot", url } });

  it("refuses an email that still has a template's instructions, even next to real words", () => {
    expect(
      emailBodyProblem(
        body(text("# We launched"), text("## Why this template works\n\n- Fast visual hierarchy."), footer),
      ),
    ).toBe("template_text");
  });

  it("refuses a button that goes nowhere", () => {
    for (const url of ["#", "", "  ", undefined, "https://", "http://"]) {
      expect(emailBodyProblem(body(text("We launched"), link(url), footer))).toBe("button_link_missing");
    }
    expect(emailBodyProblem(body(text("We launched"), link("https://example.com"), footer))).toBeNull();
  });

  it("allows starter lines that are real copy", () => {
    expect(emailBodyProblem(body(text("# Welcome aboard"), footer))).toBeNull();
  });
});

describe("blocks as the editor adds them", () => {
  const written = text("We launched");

  it("refuses sample text in columns, tagged sections and HTML, even next to real words", () => {
    const left = "**Left column**\n\nA short note.";
    for (const block of [
      { blockType: "columns", settings: { left, right: "**Right column**\n\nAnother note." } },
      { blockType: "columns", settings: { left: "Our story", right: "**Right column**\n\nAnother note." } },
      {
        blockType: "conditional",
        settings: { content: "Thanks for being a customer. Here is **20% off** your next order." },
      },
      { blockType: "html", settings: { code: '<p style="text-align:center">Your HTML here</p>' } },
    ]) {
      expect(emailBodyProblem(body(written, block, footer))).toBe("template_text");
    }
  });

  it("refuses an image that was never chosen", () => {
    for (const settings of [{}, { src: "" }, undefined]) {
      expect(emailBodyProblem(body(written, { blockType: "image", settings }))).toBe("image_missing");
    }
  });

  it("accepts the same blocks once they're filled in", () => {
    for (const block of [
      { blockType: "columns", settings: { left: "Our story", right: "Your seat" } },
      { blockType: "conditional", settings: { content: "Thanks for buying the course." } },
      { blockType: "html", settings: { code: "<p>Hello</p>" } },
      { blockType: "social", settings: { links: [{ network: "x", url: "https://x.com/me" }] } },
    ]) {
      expect(emailBodyProblem(body(block, footer))).toBeNull();
    }
  });

  it("doesn't count blocks that send nothing as content", () => {
    for (const block of [
      { blockType: "social", settings: { links: [{ network: "website", url: "" }] } },
      { blockType: "columns", settings: { left: "", right: " " } },
      { blockType: "html", settings: { code: "" } },
    ]) {
      expect(emailBodyProblem(body(block, footer))).toBe("body_empty");
      expect(emailBodyProblem(body(written, block, footer))).toBeNull();
    }
  });

  it("refuses a text link that goes nowhere, but not the unsubscribe link", () => {
    for (const url of ["", "#", "https://"]) {
      expect(emailBodyProblem(body(text(`Read [the post](${url}).`)))).toBe("button_link_missing");
    }
    expect(emailBodyProblem(body(text("Read [the post](https://example.com).")))).toBeNull();
    expect(emailBodyProblem(body(text("Read [your page]({{ page_url }}).")))).toBeNull();
    expect(emailBodyProblem(body(written, text("[Unsubscribe]()")))).toBeNull();
  });
});
