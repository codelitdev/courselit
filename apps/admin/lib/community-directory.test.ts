import { describe, expect, it } from "bun:test";
import {
  COMMUNITY_PROFILE_FIELD_OPTIONS_MAX,
  COMMUNITY_PROFILE_FIELDS_MAX,
  updateCommunityDirectorySettingsBodySchema,
} from "@courselit/api-contract";
import {
  memberProfileHasDetails,
  moveProfileField,
  type ProfileFieldDraft,
  profileFieldDrafts,
  profileFieldsDirty,
  profileFieldsPayload,
  safeProfileLinkHref,
  validateProfileFields,
} from "./community-directory";

const saved = [
  { id: "role", label: "Role", type: "text" as const, options: [] },
  { id: "level", label: "Level", type: "select" as const, options: ["New", "Pro"] },
];

function draft(change: Partial<ProfileFieldDraft> = {}): ProfileFieldDraft {
  return { key: "k", label: "Role", type: "text", options: [], ...change };
}

describe("validateProfileFields", () => {
  it("accepts the saved fields", () => {
    expect(validateProfileFields(profileFieldDrafts(saved)).valid).toBe(true);
  });

  it("needs a name, unique names and a choice for choice fields", () => {
    const result = validateProfileFields([
      draft({ key: "a", label: "  " }),
      draft({ key: "b", label: "Role" }),
      draft({ key: "c", label: "role " }),
      draft({ key: "d", label: "Level", type: "select", options: ["", " "] }),
    ]);
    expect(result.valid).toBe(false);
    expect(result.fields.a?.label).toBeDefined();
    expect(result.fields.b).toBeUndefined();
    expect(result.fields.c?.label).toBe("Another field has this name.");
    expect(result.fields.d?.options).toBe("Add at least one choice.");
  });

  it("rejects duplicate choices regardless of case", () => {
    const result = validateProfileFields([
      draft({ type: "select", options: ["Pro", "pro"] }),
    ]);
    expect(result.fields.k?.options).toBe("Each choice must be different.");
  });

  it("holds to the field and choice limits", () => {
    const options = Array.from(
      { length: COMMUNITY_PROFILE_FIELD_OPTIONS_MAX + 1 },
      (_, i) => `Option ${i}`,
    );
    expect(validateProfileFields([draft({ type: "select", options })]).valid).toBe(
      false,
    );
    const many = Array.from({ length: COMMUNITY_PROFILE_FIELDS_MAX + 1 }, (_, i) =>
      draft({ key: `k${i}`, label: `Field ${i}` }),
    );
    const result = validateProfileFields(many);
    expect(result.valid).toBe(false);
    expect(result.list).toBeDefined();
  });

  it("ignores the choices of a text field", () => {
    expect(validateProfileFields([draft({ options: ["", ""] })]).valid).toBe(true);
  });
});

describe("profileFieldsPayload", () => {
  it("keeps saved ids, trims, drops blank choices and a text field's choices", () => {
    const drafts = [
      ...profileFieldDrafts(saved),
      draft({ key: "new-1", label: " Goal ", type: "select", options: [" Ship ", ""] }),
      draft({ key: "new-2", label: "Note", options: ["leftover"] }),
    ];
    const payload = profileFieldsPayload(drafts);
    expect(payload).toEqual([
      { id: "role", label: "Role", type: "text", options: [] },
      { id: "level", label: "Level", type: "select", options: ["New", "Pro"] },
      { label: "Goal", type: "select", options: ["Ship"] },
      { label: "Note", type: "text", options: [] },
    ]);
    expect(
      updateCommunityDirectorySettingsBodySchema.safeParse({ profileFields: payload })
        .success,
    ).toBe(true);
  });
});

describe("profileFieldsDirty", () => {
  it("is clean until something changes", () => {
    const drafts = profileFieldDrafts(saved);
    expect(profileFieldsDirty(saved, drafts)).toBe(false);
    expect(profileFieldsDirty(saved, moveProfileField(drafts, 0, 1))).toBe(true);
    expect(profileFieldsDirty(saved, drafts.slice(1))).toBe(true);
    expect(
      profileFieldsDirty(saved, [drafts[0]!, { ...drafts[1]!, options: ["New"] }]),
    ).toBe(true);
    // A blank choice row isn't a change: it isn't saved.
    expect(
      profileFieldsDirty(saved, [
        drafts[0]!,
        { ...drafts[1]!, options: ["New", "Pro", ""] },
      ]),
    ).toBe(false);
  });
});

describe("moveProfileField", () => {
  it("swaps neighbours and stays put at the ends", () => {
    const drafts = profileFieldDrafts(saved);
    expect(moveProfileField(drafts, 1, -1).map((d) => d.id)).toEqual(["level", "role"]);
    expect(moveProfileField(drafts, 0, -1)).toBe(drafts);
    expect(moveProfileField(drafts, 1, 1)).toBe(drafts);
  });
});

describe("member profiles", () => {
  const empty = {
    headline: "",
    location: "",
    bio: "",
    links: [],
    showInDirectory: true,
    customFields: [{ id: "role", label: "Role", value: " " }],
  };

  it("only offers a profile with something in it", () => {
    expect(memberProfileHasDetails(undefined)).toBe(false);
    expect(memberProfileHasDetails(empty)).toBe(false);
    expect(memberProfileHasDetails({ ...empty, bio: "Hi" })).toBe(true);
    expect(
      memberProfileHasDetails({
        ...empty,
        customFields: [{ id: "role", label: "Role", value: "Maker" }],
      }),
    ).toBe(true);
  });

  it("links only http(s) URLs", () => {
    expect(safeProfileLinkHref("https://example.com/me")).toBe(
      "https://example.com/me",
    );
    expect(safeProfileLinkHref("javascript:alert(1)")).toBeNull();
    expect(safeProfileLinkHref("not a url")).toBeNull();
  });
});
