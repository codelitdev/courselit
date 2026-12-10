import { describe, expect, it } from "bun:test";
import { initialTimeZoneChoice } from "./time-zone-settings";

describe("initialTimeZoneChoice", () => {
  it("shows the saved zone", () => {
    expect(initialTimeZoneChoice("Asia/Kolkata", "Europe/Berlin")).toEqual({
      value: "Asia/Kolkata",
      suggested: false,
    });
  });

  it("suggests the browser's zone until one is saved", () => {
    expect(initialTimeZoneChoice(null, "Europe/Berlin")).toEqual({
      value: "Europe/Berlin",
      suggested: true,
    });
    expect(initialTimeZoneChoice("Mars/Olympus", "UTC")).toEqual({
      value: "UTC",
      suggested: true,
    });
  });
});
