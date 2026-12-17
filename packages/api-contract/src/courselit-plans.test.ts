import { describe, expect, it } from "bun:test";
import { courseLitPlanHighlights, courseLitTrialLimitsNote } from "./courselit-plans.js";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

describe("courseLitPlanHighlights", () => {
  it("describes the deployment's limits", () => {
    const limits = {
      pro: {
        marketing_emails_month: 25_000,
        storage_bytes: 50 * GB,
        max_upload_bytes: GB,
      },
      business: {
        marketing_emails_month: null,
        storage_bytes: 200 * GB,
        max_upload_bytes: 2 * GB,
      },
    };
    expect(courseLitPlanHighlights("pro", limits)).toEqual(
      expect.arrayContaining([
        "25,000 marketing emails a month",
        "50 GB of storage",
        "Upload files up to 1 GB",
      ]),
    );
    expect(courseLitPlanHighlights("business", limits)).toEqual(
      expect.arrayContaining([
        "Unlimited marketing email",
        "200 GB of storage",
        "Upload files up to 2 GB",
      ]),
    );
  });

  it("leaves out of Business the limits it shares with Pro", () => {
    const limits = {
      pro: { marketing_emails_month: 25_000, storage_bytes: null, max_upload_bytes: GB },
      business: {
        marketing_emails_month: 100_000,
        storage_bytes: null,
        max_upload_bytes: 2 * GB,
      },
    };
    expect(courseLitPlanHighlights("pro", limits)).toContain("Unlimited storage");
    const business = courseLitPlanHighlights("business", limits);
    expect(business).not.toContain("Unlimited storage");
    expect(business).toContain("100,000 marketing emails a month");
    expect(business).toContain("Upload files up to 2 GB");
  });

  it("lists only the features when the limits aren't known", () => {
    expect(
      courseLitPlanHighlights("pro").some((line) => line.includes("storage")),
    ).toBe(false);
  });

  it("names what only Business has", () => {
    for (const feature of [
      "SCORM lessons",
      "Single sign-on (SSO) for learners",
      "Audit log",
    ]) {
      expect(courseLitPlanHighlights("business")).toContain(feature);
      expect(courseLitPlanHighlights("pro")).not.toContain(feature);
    }
  });
});

describe("courseLitTrialLimitsNote", () => {
  it("says what a trial allows", () => {
    expect(
      courseLitTrialLimitsNote({
        marketing_emails_month: 0,
        storage_bytes: 500 * MB,
        max_upload_bytes: 100 * MB,
      }),
    ).toBe(
      "During the trial: 500 MB of storage, files up to 100 MB and no marketing emails. Removing CourseLit branding, your own code and priority support start with your first payment.",
    );
  });

  it("follows a deployment with other limits", () => {
    expect(
      courseLitTrialLimitsNote({
        marketing_emails_month: 1_000,
        storage_bytes: null,
        max_upload_bytes: null,
      }),
    ).toBe(
      "During the trial: unlimited storage, files of any size and 1,000 marketing emails a month. Removing CourseLit branding, your own code and priority support start with your first payment.",
    );
  });
});
