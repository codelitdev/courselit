import { describe, expect, it } from "bun:test";
import { opensLinkHere } from "./followed-link";

const click = (link: { target?: string } | null, keys = {}) => ({
  target: {
    closest: () => (link ? { getAttribute: () => link.target ?? null } : null),
  } as unknown as EventTarget,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...keys,
});

describe("opensLinkHere", () => {
  it("is true for a plain click on a link", () => {
    expect(opensLinkHere(click({}))).toBe(true);
  });

  it("is false for a click that isn't on a link, such as a menu group", () => {
    expect(opensLinkHere(click(null))).toBe(false);
    expect(opensLinkHere({ ...click(null), target: null })).toBe(false);
  });

  it("is false for a link that opens another tab", () => {
    expect(opensLinkHere(click({ target: "_blank" }))).toBe(false);
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"]) {
      expect(opensLinkHere(click({}, { [key]: true }))).toBe(false);
    }
  });
});
