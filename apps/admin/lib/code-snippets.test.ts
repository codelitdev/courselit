import { describe, expect, it } from "bun:test";
import type { CodeSnippet } from "@courselit/api-contract";
import {
  canAddSnippet,
  draftFromSnippet,
  EMPTY_SNIPPET_DRAFT,
  SNIPPET_CATEGORY_OPTIONS,
  type SnippetDraft,
  snippetDraftErrors,
  withSnippetRemoved,
  withSnippetSaved,
} from "./code-snippets";

const ga: CodeSnippet = {
  id: "snp_ga",
  name: "Google Analytics",
  code: "<script>gtag()</script>",
  location: "head",
  category: "analytics",
};
const chat: CodeSnippet = {
  id: "snp_chat",
  name: "Chat",
  code: "<script>chat()</script>",
  location: "body",
  category: "preferences",
};
const draft = (overrides: Partial<SnippetDraft> = {}): SnippetDraft => ({
  name: "Meta Pixel",
  code: "<script>fbq()</script>",
  location: "body",
  category: "marketing",
  ...overrides,
});

describe("the snippet dialog", () => {
  it("starts in the head with no category chosen", () => {
    expect(EMPTY_SNIPPET_DRAFT).toEqual({
      name: "",
      code: "",
      location: "head",
      category: "",
    });
    expect(Object.keys(snippetDraftErrors(EMPTY_SNIPPET_DRAFT)).sort()).toEqual([
      "category",
      "code",
      "name",
    ]);
  });

  it("offers the four categories, each explained", () => {
    expect(SNIPPET_CATEGORY_OPTIONS.map((option) => option.value)).toEqual([
      "necessary",
      "preferences",
      "analytics",
      "marketing",
    ]);
    for (const option of SNIPPET_CATEGORY_OPTIONS) {
      expect(option.description.length).toBeGreaterThan(0);
    }
  });

  it("checks the name, the code and the category as the API does", () => {
    expect(snippetDraftErrors(draft())).toEqual({});
    expect(snippetDraftErrors(draft({ name: "   " })).name).toBeDefined();
    expect(snippetDraftErrors(draft({ name: "x".repeat(101) })).name).toBeDefined();
    expect(snippetDraftErrors(draft({ name: ` ${"x".repeat(100)} ` }))).toEqual({});
    expect(snippetDraftErrors(draft({ code: " \n " })).code).toBeDefined();
    expect(snippetDraftErrors(draft({ code: "x".repeat(16_385) })).code).toBeDefined();
    expect(snippetDraftErrors(draft({ category: "" })).category).toBeDefined();
  });

  it("edits a saved snippet with its values", () => {
    expect(draftFromSnippet(chat)).toEqual({
      name: "Chat",
      code: "<script>chat()</script>",
      location: "body",
      category: "preferences",
    });
  });
});

describe("saving the list", () => {
  it("adds a new snippet at the end, without an id, name trimmed", () => {
    expect(withSnippetSaved([ga], draft({ name: "  Meta Pixel " }), null)).toEqual([
      ga,
      {
        name: "Meta Pixel",
        code: "<script>fbq()</script>",
        location: "body",
        category: "marketing",
      },
    ]);
  });

  it("replaces the edited snippet in place, keeping its id", () => {
    expect(withSnippetSaved([ga, chat], draft({ name: "GA4" }), "snp_ga")).toEqual([
      {
        id: "snp_ga",
        name: "GA4",
        code: "<script>fbq()</script>",
        location: "body",
        category: "marketing",
      },
      chat,
    ]);
  });

  it("adds instead when the edited snippet is gone", () => {
    expect(withSnippetSaved([chat], draft(), "snp_missing")).toHaveLength(2);
  });

  it("saves nothing while the dialog has errors", () => {
    expect(withSnippetSaved([ga], draft({ category: "" }), null)).toBeNull();
    expect(withSnippetSaved([ga], draft({ code: "" }), "snp_ga")).toBeNull();
  });

  it("removes a snippet and keeps the rest in order", () => {
    expect(withSnippetRemoved([ga, chat], "snp_ga")).toEqual([chat]);
    expect(withSnippetRemoved([ga, chat], "nope")).toEqual([ga, chat]);
  });

  it("allows up to 30 snippets", () => {
    expect(canAddSnippet(Array.from({ length: 29 }, () => ga))).toBe(true);
    expect(canAddSnippet(Array.from({ length: 30 }, () => ga))).toBe(false);
  });
});
