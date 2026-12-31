import { describe, expect, it } from "bun:test";
import { learnerPageMetadata } from "./learner-page-metadata";

describe("learnerPageMetadata", () => {
  it("names the page from the school's translations", async () => {
    // No school answers here, so the texts fall back to English.
    const generate = learnerPageMetadata((t) => t("layout.navMembers"));
    expect(await generate({ params: Promise.resolve({ schoolId: "" }) })).toEqual({
      title: "Members",
    });
  });
});
