import { describe, expect, it } from "bun:test";
import { getLearnerMessages, type LearnerLocale } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl";
import {
  learnerUploadErrorMessage,
  type UploadMessagesTranslator,
} from "./upload-errors";

function editorTranslator(locale: LearnerLocale): UploadMessagesTranslator {
  return createTranslator({
    locale,
    messages: getLearnerMessages(locale),
    namespace: "editor",
  }) as UploadMessagesTranslator;
}

describe("learnerUploadErrorMessage", () => {
  it("explains refusals without plan or usage numbers", () => {
    const t = editorTranslator("en");
    const storage = learnerUploadErrorMessage(403, "upload_not_allowed", "x", t);
    expect(storage).not.toMatch(/\d/);
    expect(learnerUploadErrorMessage(429, "", "x", t)).toContain("last hour");
    expect(learnerUploadErrorMessage(403, "", "x", t)).toContain("can't upload");
    expect(learnerUploadErrorMessage(500, "", "Unable to upload.", t)).toBe(
      "Unable to upload.",
    );
  });

  it("speaks the school's language", () => {
    const t = editorTranslator("de");
    expect(learnerUploadErrorMessage(403, "", "x", t)).toBe(
      "Du kannst hier keine Dateien hochladen.",
    );
    expect(
      learnerUploadErrorMessage(400, "unsupported_community_media_type", "x", t),
    ).toBe("Wähle ein Bild, ein Video, eine Audiodatei oder ein PDF.");
    expect(learnerUploadErrorMessage(403, "toString", "x", t)).toBe(
      "Du kannst hier keine Dateien hochladen.",
    );
  });
});
