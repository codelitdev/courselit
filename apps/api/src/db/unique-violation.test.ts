import { describe, expect, it } from "bun:test";
import { isUniqueViolation } from "./unique-violation.js";

describe("isUniqueViolation", () => {
  const pgError = { code: "23505", constraint: "community_reports_account_uidx" };

  it("finds a unique violation wrapped in a query error", () => {
    const wrapped = Object.assign(new Error("Failed query: insert into ..."), {
      cause: pgError,
    });
    expect(isUniqueViolation(wrapped)).toBe(true);
    expect(isUniqueViolation(wrapped, "community_reports_account_uidx")).toBe(true);
  });

  it("matches only the named constraint when one is given", () => {
    expect(isUniqueViolation(pgError, "community_reports_public_id_unique")).toBe(false);
  });

  it("matches a group of constraints by pattern", () => {
    const plan = { code: "23505", constraint: "storefront_plans_active_free_type_uidx" };
    expect(isUniqueViolation(plan, /^storefront_plans_active_/)).toBe(true);
    expect(isUniqueViolation(pgError, /^storefront_plans_active_/)).toBe(false);
  });

  it("is false for other errors", () => {
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});
