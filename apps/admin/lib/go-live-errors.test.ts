import { describe, expect, it } from "bun:test";
import { goLiveErrorMessage } from "./go-live-errors";

describe("goLiveErrorMessage", () => {
  it("explains a missing payment provider", () => {
    expect(goLiveErrorMessage("payment_provider_required")).toContain("payment method");
  });

  it("explains a download without live files", () => {
    expect(goLiveErrorMessage("download_files_required")).toContain("file");
  });

  it("explains a course without live lessons", () => {
    expect(goLiveErrorMessage("course_lessons_required")).toContain("lesson");
  });

  it("leaves other reasons to the caller", () => {
    expect(goLiveErrorMessage("slug_taken")).toBeNull();
    expect(goLiveErrorMessage(undefined)).toBeNull();
  });
});
