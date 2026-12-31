import { BUILTIN_SYSTEM_TEMPLATES } from "./system-email-templates";
import { describe, expect, it } from "bun:test";
import { isEmailNotReadyError, isMailingAddressRequiredError } from "./mail-errors";
import {
  EMAIL_READINESS_MESSAGES,
  emailBodyProblem,
  emailReadinessProblem,
} from "@courselit/api-contract/email-readiness";
import { defaultTemplateEmail } from "@sendlit/email-blocks";
import * as editorBlocks from "@sendlit/email-editor/blocks";
import {
  emailReadinessMessage,
  isMailingAddressMissing,
  sequenceReadinessMessage,
} from "./email-readiness";

const text = (content: string) => ({ blockType: "text", settings: { content } });
const footer = { blockType: "footer", settings: {} };
const body = (...blocks: unknown[]) => ({ content: blocks });
const blank = body(
  text("# Start writing here\n\nAdd your message, links, and call to action."),
  footer,
);
const written = body(text("Real words"), footer);

describe("emailReadinessProblem and message", () => {
  it("checks the subject before the body", () => {
    expect(emailReadinessProblem({ subject: " ", content: blank })).toBe("subject_empty");
    expect(emailReadinessProblem({ content: written })).toBe("subject_empty");
    expect(emailReadinessProblem({ subject: "Hi", content: blank })).toBe("body_placeholder");
    expect(emailReadinessProblem({ subject: "Hi", content: written })).toBeNull();
  });
  it("returns text only when something is wrong", () => {
    expect(emailReadinessMessage({ subject: "Hi", content: written })).toBeNull();
    expect(emailReadinessMessage({ subject: "Hi", content: blank })).toContain(
      "Start writing here",
    );
    expect(emailReadinessMessage({ subject: "", content: written })).toContain("subject");
  });
});

describe("sequenceReadinessMessage", () => {
  const ok = { subject: "Hi", content: written, published: true };
  it("names the first published email that is not ready", () => {
    const message = sequenceReadinessMessage([ok, { ...ok, content: blank }]);
    expect(message).toStartWith("Email 2:");
  });
  it("ignores draft emails and empty sequences", () => {
    expect(sequenceReadinessMessage([ok, { ...ok, published: false, content: blank }])).toBeNull();
    expect(sequenceReadinessMessage([])).toBeNull();
  });
});

describe("mailing address helpers", () => {
  it("treats blank or absent addresses as missing", () => {
    expect(isMailingAddressMissing(null)).toBe(true);
    expect(isMailingAddressMissing({})).toBe(true);
    expect(isMailingAddressMissing({ postalAddress: null })).toBe(true);
    expect(
      isMailingAddressMissing({ postalAddress: { line1: "1 Main St", country: "US" } }),
    ).toBe(false);
  });
  it("recognises the API's mailing address conflict", () => {
    expect(
      isMailingAddressRequiredError(
        "Add your mailing address in Marketing → Settings before sending email.",
      ),
    ).toBe(true);
    expect(isMailingAddressRequiredError("Add a subject before sending this email.")).toBe(
      false,
    );
  });
});

describe("isEmailNotReadyError", () => {
  it("recognises every readiness message, with or without an email prefix", () => {
    for (const message of Object.values(EMAIL_READINESS_MESSAGES)) {
      expect(isEmailNotReadyError(message)).toBe(true);
      expect(isEmailNotReadyError(`Email 2: ${message}`)).toBe(true);
    }
  });
  it("ignores other errors", () => {
    expect(isEmailNotReadyError("Unable to activate sequence")).toBe(false);
    expect(
      isEmailNotReadyError("Add your mailing address in Marketing → Settings before sending email."),
    ).toBe(false);
  });
});

describe("the templates and blocks creators start from", () => {
  it("refuses every untouched built-in template", () => {
    for (const template of BUILTIN_SYSTEM_TEMPLATES) {
      expect(emailBodyProblem(template.content)).toBe(
        template.templateId === "system:blank" ? "body_placeholder" : "template_text",
      );
    }
  });

  it("refuses the sample email the installed editor falls back to", () => {
    expect(emailBodyProblem(defaultTemplateEmail)).toBe("template_text");
  });

  it("knows the installed Blank starter's heading, even beside real words", () => {
    const blankTemplate = BUILTIN_SYSTEM_TEMPLATES.find(
      (template) => template.templateId === "system:blank",
    )!;
    const [starter, ...rest] = blankTemplate.content.content;
    const heading = String(starter!.settings.content).split("\n")[0]!;
    expect(emailBodyProblem(body(text(`${heading}\n\nReal words`), ...rest))).toBe(
      "body_placeholder",
    );
  });

  // Reads the installed editor, so a new block or new sample text fails here.
  it("refuses every block left as the editor adds it", () => {
    const harmless = ["text", "separator", "spacer", "social"];
    const blocks = Object.values(editorBlocks).filter((block) => block?.metadata?.name);
    expect(blocks.length).toBeGreaterThanOrEqual(9);
    for (const { metadata, defaultSettings } of blocks) {
      const added = { blockType: metadata.name, settings: defaultSettings?.() ?? {} };
      const problem = emailBodyProblem(body(text("Real words"), added, footer));
      if (harmless.includes(metadata.name)) expect([metadata.name, problem]).toEqual([metadata.name, null]);
      else expect([metadata.name, problem]).not.toEqual([metadata.name, null]);
    }
  });
});
