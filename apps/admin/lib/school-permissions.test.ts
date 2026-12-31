import { describe, expect, it } from "bun:test";
import {
  missingCommunityPermission,
  missingSettingsPermission,
} from "./school-permissions";

const can = (...permissions: string[]) => ({ permissions });

describe("missingSettingsPermission", () => {
  it("names the permission a section needs", () => {
    const viewer = can("products:read", "contacts:read");
    expect(missingSettingsPermission("payment", viewer)).toBe("commerce:manage");
    expect(missingSettingsPermission("audit-log", viewer)).toBe("school:write");
    expect(missingSettingsPermission("team", viewer)).toBe("members:read");
    expect(missingSettingsPermission("login-providers", viewer)).toBe("school:read");
  });

  it("is null once granted, and for sections anyone can open", () => {
    expect(missingSettingsPermission("payment", can("commerce:manage"))).toBeNull();
    expect(missingSettingsPermission("notifications", can())).toBeNull();
  });
});

describe("missingCommunityPermission", () => {
  it("needs communities:write for the community's own settings", () => {
    expect(missingCommunityPermission("details", can())).toBe("communities:write");
    expect(missingCommunityPermission("details", can("communities:read"))).toBe(
      "communities:write",
    );
    expect(missingCommunityPermission("details", can("communities:write"))).toBeNull();
  });

  it("lets moderators open posts and reports only", () => {
    const moderator = can("communities:read", "communities:moderate");
    expect(missingCommunityPermission("posts", moderator)).toBeNull();
    expect(missingCommunityPermission("reports", moderator)).toBeNull();
    expect(missingCommunityPermission("spaces", moderator)).toBe("communities:write");
    expect(missingCommunityPermission("posts", can("communities:read"))).toBe(
      "communities:write",
    );
  });

  it("needs to see the community to open its analytics", () => {
    expect(
      missingCommunityPermission(
        "analytics",
        can("communities:read", "analytics:read"),
      ),
    ).toBeNull();
    expect(missingCommunityPermission("analytics", can("analytics:read"))).toBe(
      "communities:read",
    );
    expect(missingCommunityPermission("analytics", can("communities:read"))).toBe(
      "communities:write",
    );
  });
});
