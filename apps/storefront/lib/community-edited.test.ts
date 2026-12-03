import { describe, expect, it } from "bun:test";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { editedNote } from "./community-edited";

describe("editedNote", () => {
  it("is empty for content that was never edited", () => {
    expect(editedNote(null)).toBeNull();
    expect(editedNote(undefined)).toBeNull();
    expect(editedNote("")).toBeNull();
  });

  it("ignores a date it can't read", () => {
    expect(editedNote("not a date")).toBeNull();
  });

  it("labels edited content and gives the time in its title", () => {
    const note = editedNote("2026-03-06T10:30:00.000Z");
    expect(note?.label).toBe("Edited");
    expect(note?.title).toStartWith("Edited ");
  });

  it("uses the given words and date format", () => {
    const { t, format } = createLearnerTranslator("fr");
    const note = editedNote("2026-03-06T10:30:00.000Z", {
      label: t("community.editedNote.label"),
      title: (when) =>
        t("community.editedNote.title", {
          when: format.dateTime(when, { dateStyle: "medium", timeStyle: "short" }),
        }),
    });
    expect(note?.label).toBe("Modifié");
    expect(note?.title).toStartWith("Modifié le 6 mars 2026");
  });
});
