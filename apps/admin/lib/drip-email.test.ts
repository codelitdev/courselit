import { describe, expect, test } from "bun:test";
import {
  DEFAULT_UNLOCK_BODY,
  DEFAULT_UNLOCK_SUBJECT,
  initialUnlockSubject,
  unlockEmailStatus,
} from "./drip-email";

describe("initialUnlockSubject", () => {
  test("starts a never-saved email with the default subject", () => {
    expect(initialUnlockSubject({ subject: "", updatedAt: null })).toBe(
      DEFAULT_UNLOCK_SUBJECT,
    );
  });

  test("keeps a saved subject, even an empty one", () => {
    expect(initialUnlockSubject({ subject: "Week 2", updatedAt: "2026-12-01" })).toBe(
      "Week 2",
    );
    expect(initialUnlockSubject({ subject: "", updatedAt: "2026-12-01" })).toBe("");
  });
});

describe("unlockEmailStatus", () => {
  test("says nothing on a fresh, unedited email", () => {
    expect(
      unlockEmailStatus({ saving: false, saved: false, edited: false }),
    ).toBeNull();
  });

  test("reports edits, saving and saved", () => {
    expect(unlockEmailStatus({ saving: false, saved: false, edited: true })).toBe(
      "unsaved",
    );
    expect(unlockEmailStatus({ saving: false, saved: true, edited: true })).toBe(
      "unsaved",
    );
    expect(unlockEmailStatus({ saving: true, saved: false, edited: true })).toBe(
      "saving",
    );
    expect(unlockEmailStatus({ saving: false, saved: true, edited: false })).toBe(
      "saved",
    );
  });
});

describe("DEFAULT_UNLOCK_BODY", () => {
  test("doesn't name a product type", () => {
    expect(DEFAULT_UNLOCK_BODY).not.toMatch(/course|download/i);
  });
});
