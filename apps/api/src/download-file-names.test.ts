import { describe, expect, it } from "bun:test";
import { attachmentDisposition, safeFileName } from "./downloads.js";

describe("safeFileName", () => {
  it("keeps names in any language", () => {
    for (const name of ["é.pdf", "Übungsplan.pdf", "योग.png", "漢字.txt", "party 🎉.png", "Priya’s photo.png"]) {
      expect(safeFileName(name, "file")).toBe(name);
    }
    // macOS writes é as two characters.
    expect(safeFileName("e\u0301.pdf", "file")).toBe("é.pdf");
  });

  it("replaces slashes, control characters and what Windows refuses", () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j.txt', "file")).toBe("a-b-c-d-e-f-g-h-i-j.txt");
    expect(safeFileName("a\0b\u202Egnp.exe", "file")).toBe("a-b-gnp.exe");
    expect(safeFileName("..", "file")).toBe("file");
    expect(safeFileName("  ", "file")).toBe("file");
  });

  it("stays short enough for a file system without cutting a character", () => {
    const name = safeFileName("漢".repeat(200), "file");
    expect(name).toBe("漢".repeat(80));
  });
});

describe("attachmentDisposition", () => {
  it("carries the real name beside a plain one", () => {
    expect(attachmentDisposition("L'été.zip")).toBe(
      "attachment; filename=\"L'-t-.zip\"; filename*=UTF-8''L%27%C3%A9t%C3%A9.zip",
    );
    expect(attachmentDisposition("Private handouts.zip")).toBe(
      "attachment; filename=\"Private handouts.zip\"; filename*=UTF-8''Private%20handouts.zip",
    );
  });
});
