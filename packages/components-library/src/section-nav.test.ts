import { describe, expect, it } from "bun:test";
import { visibleSectionGroups } from "./section-nav";

describe("visibleSectionGroups", () => {
  it("drops groups left with no sections, keeping the order of the rest", () => {
    const groups = [
      {
        key: "general",
        label: "General",
        items: [{ value: "payment", label: "Payments", href: "/settings?tab=payment" }],
      },
      { key: "owner", label: "Owner only", items: [] },
      {
        key: "access",
        label: "Access",
        items: [{ value: "team", label: "Team", href: "/settings?tab=team" }],
      },
    ];
    expect(visibleSectionGroups(groups).map((group) => group.key)).toEqual([
      "general",
      "access",
    ]);
  });
});
