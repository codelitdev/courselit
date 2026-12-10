import { describe, expect, it } from "bun:test";
import type { CommunityProfileField } from "@courselit/api-contract";
import {
  communityDirectoryPath,
  communityFieldAnswersBody,
  communityFieldAnswersChanged,
  communityMemberPath,
  directoryUnavailableReason,
  learnerCommunityProfilePath,
  memberBadges,
  memberInitials,
  memberPostHref,
  memberProfileHref,
  sameProfileLinks,
  validateProfileLinks,
} from "./community-directory";
import { RequestError } from "./request-json";

describe("validateProfileLinks", () => {
  it("keeps filled rows, trimmed, and drops blank ones", () => {
    expect(
      validateProfileLinks([
        { label: " Site ", url: " https://example.com " },
        { label: "", url: "  " },
        { label: "Blog", url: "http://blog.example.com/me" },
      ]),
    ).toEqual({
      links: [
        { label: "Site", url: "https://example.com" },
        { label: "Blog", url: "http://blog.example.com/me" },
      ],
      problems: [null, null, null],
      valid: true,
    });
  });

  it("says why a row can't be saved", () => {
    const result = validateProfileLinks([
      { label: "", url: "https://example.com" },
      { label: "Site", url: "" },
      { label: "Site", url: "example.com" },
      { label: "Script", url: "javascript:alert(1)" },
      { label: "Mail", url: "mailto:me@example.com" },
    ]);
    expect(result.problems).toEqual([
      "labelRequired",
      "urlRequired",
      "urlInvalid",
      "urlInvalid",
      "urlInvalid",
    ]);
    expect(result.valid).toBe(false);
    expect(result.links).toEqual([]);
  });

  it("is invalid with more links than a profile holds", () => {
    const drafts = Array.from({ length: 6 }, (_, index) => ({
      label: `Link ${index}`,
      url: `https://example.com/${index}`,
    }));
    expect(validateProfileLinks(drafts).valid).toBe(false);
    expect(validateProfileLinks(drafts.slice(0, 5)).valid).toBe(true);
  });
});

describe("sameProfileLinks", () => {
  it("compares labels, URLs and order", () => {
    const a = [
      { label: "A", url: "https://a.example" },
      { label: "B", url: "https://b.example" },
    ];
    expect(sameProfileLinks(a, [...a])).toBe(true);
    expect(sameProfileLinks(a, [a[1]!, a[0]!])).toBe(false);
    expect(sameProfileLinks(a, a.slice(0, 1))).toBe(false);
    expect(sameProfileLinks(a, [{ ...a[0]!, label: "Z" }, a[1]!])).toBe(false);
  });
});

const fields: CommunityProfileField[] = [
  { id: "role", label: "Role", type: "text", options: [] },
  { id: "level", label: "Level", type: "select", options: ["Beginner", "Expert"] },
];

describe("communityFieldAnswersBody", () => {
  it("keeps trimmed answers to known fields", () => {
    expect(
      communityFieldAnswersBody(fields, {
        role: "  Designer ",
        level: "Expert",
        gone: "x",
      }),
    ).toEqual({ role: "Designer", level: "Expert" });
  });

  it("drops blank answers and choices that are no longer options", () => {
    expect(communityFieldAnswersBody(fields, { role: "   ", level: "Wizard" })).toEqual(
      {},
    );
  });
});

describe("communityFieldAnswersChanged", () => {
  it("ignores whitespace and blank answers", () => {
    expect(
      communityFieldAnswersChanged(
        fields,
        { role: "Designer" },
        { role: " Designer ", level: "" },
      ),
    ).toBe(false);
    expect(
      communityFieldAnswersChanged(fields, { role: "Designer" }, { role: "" }),
    ).toBe(true);
    expect(communityFieldAnswersChanged(fields, {}, { level: "Beginner" })).toBe(true);
  });
});

describe("API and page paths", () => {
  it("builds the directory query with only the filters in use", () => {
    expect(communityDirectoryPath("c 1")).toBe(
      "/api/v1/learner/communities/c%201/members",
    );
    expect(
      communityDirectoryPath("c1", {
        search: "  ada ",
        spaceId: "s1",
        planId: "",
        cursor: "next",
        limit: 24,
      }),
    ).toBe(
      "/api/v1/learner/communities/c1/members?search=ada&spaceId=s1&cursor=next&limit=24",
    );
  });

  it("encodes ids", () => {
    expect(communityMemberPath("c1", "m/1")).toBe(
      "/api/v1/learner/communities/c1/members/m%2F1",
    );
    expect(learnerCommunityProfilePath("c1")).toBe(
      "/api/v1/learner/communities/c1/profile",
    );
    expect(memberProfileHref("m1")).toBe("/dashboard/members/m1");
  });

  it("links a post to its space, or nowhere without one", () => {
    expect(memberPostHref({ id: "p1", spaceId: "s1" })).toBe("/dashboard/s/s1/p1");
    expect(memberPostHref({ id: "p1", spaceId: null })).toBeNull();
  });
});

describe("directoryUnavailableReason", () => {
  it("reads the status of a failed request", () => {
    expect(directoryUnavailableReason(new RequestError("x", 404))).toBe("off");
    expect(directoryUnavailableReason(new RequestError("x", 403))).toBe("forbidden");
    expect(directoryUnavailableReason(new RequestError("x", 500))).toBe("error");
    expect(directoryUnavailableReason(new Error("offline"))).toBe("error");
  });
});

describe("memberBadges", () => {
  it("shows a role other than member, then team", () => {
    expect(memberBadges({ role: "member", team: false })).toEqual([]);
    expect(memberBadges({ role: "moderator", team: false })).toEqual(["moderator"]);
    expect(memberBadges({ role: "owner", team: true })).toEqual(["owner", "team"]);
    expect(memberBadges({ role: "member", team: true })).toEqual(["team"]);
  });
});

describe("memberInitials", () => {
  it("uses the first letters of up to two names", () => {
    expect(memberInitials("ada lovelace byron")).toBe("AL");
    expect(memberInitials("  Grace ")).toBe("G");
    expect(memberInitials("")).toBe("?");
  });
});
