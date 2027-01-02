import { describe, expect, it } from "bun:test";
import { scormActivitiesWarning } from "./scorm-activities";

describe("scormActivitiesWarning", () => {
  it("warns only about packages with more than one activity", () => {
    expect(scormActivitiesWarning(18)).toContain("18 activities");
    expect(scormActivitiesWarning(2)).toContain("only open the first one");
    expect(scormActivitiesWarning(1)).toBeNull();
    // A lesson without a package, or one saved before the count was kept.
    expect(scormActivitiesWarning(undefined)).toBeNull();
  });
});
