import { describe, expect, it } from "bun:test";
import { overviewState } from "./overview-access";

const moderator = { permissions: ["communities:read", "communities:moderate"] };
const manager = { permissions: ["analytics:read"] };

describe("overviewState (#1290)", () => {
  it("tells a teammate without analytics so, instead of loading forever", () => {
    expect(overviewState({ school: moderator, loaded: false, failed: false })).toBe("no_access");
    expect(overviewState({ school: { permissions: [] }, loaded: false, failed: true })).toBe(
      "no_access",
    );
  });

  it("shows the numbers, their loading and their failure to everyone else", () => {
    expect(overviewState({ school: manager, loaded: false, failed: false })).toBe("loading");
    expect(overviewState({ school: manager, loaded: true, failed: false })).toBe("ready");
    expect(overviewState({ school: manager, loaded: false, failed: true })).toBe("failed");
  });
});
