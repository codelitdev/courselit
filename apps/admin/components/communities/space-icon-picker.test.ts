import { describe, expect, it } from "bun:test";
import { Megaphone, MessagesSquare } from "lucide-react";
import { spaceIconFor } from "./space-icon-picker";

describe("spaceIconFor", () => {
  it("draws the chosen icon, and the default for anything else", () => {
    expect(spaceIconFor("Megaphone")).toBe(Megaphone);
    for (const name of [null, undefined, "", "NotAnIcon", "megaphone"]) {
      expect(spaceIconFor(name)).toBe(MessagesSquare);
    }
  });
});
