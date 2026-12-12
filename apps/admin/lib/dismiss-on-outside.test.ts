import { describe, expect, it } from "bun:test";
import { shouldDismiss } from "./dismiss-on-outside";

const inside = { id: "inside" };
const container = { contains: (node: unknown) => node === inside };

describe("shouldDismiss", () => {
  it("closes on Escape and ignores other keys", () => {
    expect(shouldDismiss({ type: "keydown", key: "Escape", target: inside }, container)).toBe(true);
    expect(shouldDismiss({ type: "keydown", key: "Enter", target: inside }, container)).toBe(false);
  });

  it("closes on a press outside, not inside", () => {
    expect(shouldDismiss({ type: "pointerdown", target: { id: "page" } }, container)).toBe(true);
    expect(shouldDismiss({ type: "pointerdown", target: inside }, container)).toBe(false);
  });

  it("stays open without a mounted container", () => {
    expect(shouldDismiss({ type: "pointerdown", target: inside }, null)).toBe(false);
  });
});
