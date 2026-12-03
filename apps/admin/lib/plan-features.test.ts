import { describe, expect, it } from "bun:test";
import {
  NO_PLAN_UPLOAD_LIMIT_BYTES,
  planFeatureChecker,
  planUploadLimit,
} from "./plan-features";

describe("planFeatureChecker", () => {
  it("answers from the plan's features", () => {
    const has = planFeatureChecker(["scorm"]);
    expect(has("scorm")).toBe(true);
    expect(has("audit_log")).toBe(false);
  });

  it("locks nothing while the features are unknown; the API still decides", () => {
    expect(planFeatureChecker(null)("scorm")).toBe(true);
  });
});

describe("planUploadLimit", () => {
  it("uses the plan's largest upload", () => {
    expect(planUploadLimit(100 * 1024 * 1024)).toBe(100 * 1024 * 1024);
  });

  it("falls back to MediaLit's largest upload when the plan has none or it is unknown", () => {
    for (const value of [null, undefined, 0, "1GB"]) {
      expect(planUploadLimit(value)).toBe(NO_PLAN_UPLOAD_LIMIT_BYTES);
    }
  });
});
