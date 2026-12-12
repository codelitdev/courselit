import { describe, expect, test } from "bun:test";
import { BUILTIN_SYSTEM_TEMPLATES } from "./system-email-templates";

describe("built-in email templates", () => {
  test("start with empty preview text, so no template description is sent", () => {
    for (const template of BUILTIN_SYSTEM_TEMPLATES) {
      const meta = (template.content as { meta?: { previewText?: string } }).meta;
      expect(meta?.previewText ?? "").toBe("");
    }
  });
});
