import { describe, expect, test } from "bun:test";
import { PlainUi } from "../src/ui.ts";

describe("plain output", () => {
  test("marks warnings, errors and finished steps, and indents notes", () => {
    const lines: string[] = [];
    const ui = new PlainUi((line) => lines.push(line));
    ui.warn("low memory");
    ui.error("port 80 is busy");
    const spin = ui.spinner();
    spin.start("Starting");
    spin.stop("Started");
    ui.note("one\ntwo", "DNS");
    ui.outro("Done");
    expect(lines).toEqual([
      "! low memory",
      "✗ port 80 is busy",
      "Starting…",
      "✓ Started",
      "",
      "DNS:",
      "  one",
      "  two",
      "",
      "Done",
    ]);
  });

  test("doesn't read stdin until a question is asked", () => {
    const ui = new PlainUi(() => {});
    ui.info("no questions");
    ui.close();
    expect(ui.fail()).toBe(false);
  });
});
