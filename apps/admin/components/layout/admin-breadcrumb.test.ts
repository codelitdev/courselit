import { describe, expect, it } from "bun:test";
import { adminPageTitle } from "./admin-breadcrumb";

describe("adminPageTitle", () => {
  it("names the page and what it belongs to", () => {
    expect(adminPageTitle("/", [])).toBe("Overview | CourseLit admin");
    expect(adminPageTitle("/settings/team", [])).toBe(
      "Team · Settings | CourseLit admin",
    );
  });

  it("uses the page's own trail, such as the course's name", () => {
    expect(
      adminPageTitle("/products/prd_1/content", [
        { label: "Products" },
        { label: "Ink basics" },
        { label: "Content" },
      ]),
    ).toBe("Content · Ink basics | CourseLit admin");
  });

  it("falls back to the area for pages without a trail", () => {
    expect(adminPageTitle("/team-invitations/inv_1", [])).toBe(
      "Team invitations | CourseLit admin",
    );
  });
});
