import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { isCourseLitAdminApiRequest } from "./permission-denied-feedback";

const originalWindow = globalThis.window;

beforeAll(() => {
  (globalThis as { window?: unknown }).window = {
    location: { origin: "https://admin.example.com" },
  };
});

afterAll(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = originalWindow;
});

describe("permission-denied toast", () => {
  it("covers the admin's own API requests", () => {
    expect(isCourseLitAdminApiRequest("/api/v1/products")).toBe(true);
    expect(isCourseLitAdminApiRequest("/api/school/select")).toBe(true);
    expect(
      isCourseLitAdminApiRequest("https://other.example.com/api/v1/products"),
    ).toBe(false);
    expect(isCourseLitAdminApiRequest("/api/auth/get-session")).toBe(false);
  });

  it("stays quiet when a screen looks up the plan's features", () => {
    expect(isCourseLitAdminApiRequest("/api/v1/school/plan-features")).toBe(false);
  });

  it("leaves the team invitation page to explain its own 403s (#1165)", () => {
    expect(isCourseLitAdminApiRequest("/api/v1/team-invitations/preview")).toBe(false);
    expect(isCourseLitAdminApiRequest("/api/v1/team-invitations/accept")).toBe(false);
    expect(isCourseLitAdminApiRequest("/api/v1/team-invitations/reject")).toBe(false);
  });
});
