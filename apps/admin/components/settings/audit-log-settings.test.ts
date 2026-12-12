import { describe, expect, it } from "bun:test";
import { auditActionLabel, auditActorLabel } from "./audit-log-settings";

describe("audit log labels", () => {
  it("names who did it", () => {
    expect(
      auditActorLabel({ kind: "user", name: "Maya", email: "m@example.com" }),
    ).toBe("Maya");
    expect(auditActorLabel({ kind: "user", name: null, email: "m@example.com" })).toBe(
      "m@example.com",
    );
    expect(auditActorLabel({ kind: "user", name: null, email: null })).toBe(
      "A removed account",
    );
    expect(auditActorLabel({ kind: "system", name: null, email: null })).toBe(
      "CourseLit",
    );
  });

  it("turns action keys into words", () => {
    expect(auditActionLabel("school.updated")).toBe("School updated");
    expect(auditActionLabel("learner.owner_profile_provisioned")).toBe(
      "Learner owner profile provisioned",
    );
  });

  it("calls resources what the admin calls them (#1079)", () => {
    expect(auditActionLabel("coupon.created")).toBe("Discount code created");
    expect(auditActionLabel("api_key.revoked")).toBe("API key revoked");
    expect(auditActionLabel("login_method.enabled")).toBe("Login method enabled");
    expect(auditActionLabel("broadcast.sent")).toBe("Broadcast sent");
  });
});
