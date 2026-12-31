import { describe, expect, it } from "bun:test";
import { MARKETING_VARIABLES } from "./email-editor-blocks";

describe("MARKETING_VARIABLES", () => {
  it("offers no merge tag that only the footer may use", () => {
    const tags = MARKETING_VARIABLES.map(({ tag }) => tag);
    expect(tags).toContain("{{ subscriber.name }}");
    expect(tags.join(" ")).not.toMatch(/\b(address|unsubscribe_link)\b/);
  });
});
