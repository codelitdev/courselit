import { describe, expect, test } from "bun:test";
import { countNoun } from "./count-noun";

describe("countNoun", () => {
  test("is singular only for one", () => {
    expect(countNoun(1, "contact")).toBe("contact");
    expect(countNoun(0, "contact")).toBe("contacts");
    expect(countNoun(2, "recipient")).toBe("recipients");
  });

  test("is plural while the count is unknown", () => {
    expect(countNoun(null, "recipient")).toBe("recipients");
    expect(countNoun(undefined, "recipient")).toBe("recipients");
  });

  test("takes an irregular plural", () => {
    expect(countNoun(3, "person", "people")).toBe("people");
  });
});
