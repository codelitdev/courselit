import { describe, expect, it } from "bun:test";
import { isSchoolOptional } from "./school-optional";

describe("isSchoolOptional", () => {
  it("opens the account, schools and setup pages without a school", () => {
    for (const path of ["/account", "/account/", "/schools", "/onboarding/setup"]) {
      expect(isSchoolOptional(path)).toBe(true);
    }
  });

  it("needs a school for everything else, billing included", () => {
    for (const path of ["/", "/account/billing", "/settings", "/products"]) {
      expect(isSchoolOptional(path)).toBe(false);
    }
  });
});
