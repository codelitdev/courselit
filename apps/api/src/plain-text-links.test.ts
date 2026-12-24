import { describe, expect, it } from "bun:test";
import { withoutLinks } from "./plain-text-links.js";

describe("withoutLinks", () => {
  it("takes out web and email addresses", () => {
    expect(withoutLinks("Start at https://example.com/a?b=1 today")).toBe(
      "Start at today",
    );
    expect(withoutLinks("See [our guide](https://example.com/guide)")).toBe(
      "See [our guide]",
    );
    expect(withoutLinks("Visit www.example.com or example.com/start.")).toBe(
      "Visit or",
    );
    expect(withoutLinks("Write to help@example.com for help")).toBe(
      "Write to for help",
    );
  });

  it("leaves nothing a mail app would link, and keeps the words", () => {
    expect(withoutLinks("Go to example.com now")).toBe("Go to example. com now");
    expect(withoutLinks("Go to example.xn--p1ai now")).toBe(
      "Go to example. xn--p1ai now",
    );
    expect(withoutLinks("Glad you joined.Please say hi")).toBe(
      "Glad you joined. Please say hi",
    );
    expect(withoutLinks("Learn Node.js")).toBe("Learn Node. js");
  });

  it("keeps ordinary text as it is", () => {
    const text =
      "Welcome!\n\nWe meet at 7.30 p.m., e.g. on Mondays (online).\nBring a pen.";
    expect(withoutLinks(text)).toBe(text);
  });
});
