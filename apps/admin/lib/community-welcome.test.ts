import { describe, expect, it } from "bun:test";
import { welcomeMessageDirty, welcomeMessageSavedNotice } from "./community-welcome";

describe("welcomeMessageDirty", () => {
  it("ignores whitespace the API trims anyway", () => {
    expect(welcomeMessageDirty("Hello", "  Hello\n")).toBe(false);
    expect(welcomeMessageDirty("Hello", "Hello there")).toBe(true);
    expect(welcomeMessageDirty("", "   ")).toBe(false);
  });
});

describe("welcomeMessageSavedNotice", () => {
  it("says whether new members will get a message", () => {
    expect(welcomeMessageSavedNotice("Hi")).toContain("saved");
    expect(welcomeMessageSavedNotice("  ")).toContain("removed");
  });
});
