import { describe, expect, it } from "bun:test";
import { extractMentionIds } from "@courselit/api-contract/community-mentions";
import { validateContent } from "@frontlit/text-editor/blocks";
import { createEditorExtensions } from "@frontlit/text-editor";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { nextMentionIndex } from "@/components/communities/learner-mention-picker";
import { communityMentionProfile } from "./community-mention-extension";
import {
  communityContentForReaders,
  findMentionQuery,
  insertMention,
} from "./community-mentions";
import { communityTextProfile } from "./community-text-profile";

const controller = { onQuery: () => undefined, onKeyDown: () => false };

describe("findMentionQuery", () => {
  it("finds the name typed after @", () => {
    expect(findMentionQuery("Hi @")).toEqual({ query: "", length: 1 });
    expect(findMentionQuery("@car")).toEqual({ query: "car", length: 4 });
    expect(findMentionQuery("thanks (@Zoë")).toEqual({ query: "Zoë", length: 4 });
    expect(findMentionQuery("Hi @Carol C")).toEqual({ query: "Carol C", length: 8 });
  });

  it("ignores emails, finished words and long text", () => {
    expect(findMentionQuery("mail ann@example")).toBeNull();
    expect(findMentionQuery("@Carol Cook is")).toBeNull();
    expect(findMentionQuery("no at sign")).toBeNull();
    expect(findMentionQuery(`@${"a".repeat(41)}`)).toBeNull();
  });
});

describe("the mention profile", () => {
  const profile = communityMentionProfile(controller);
  const schema = getSchema(
    createEditorExtensions(profile, {
      placeholder: "",
      ui: new Map(),
      getItems: () => [],
    }),
  );

  it("builds an editor schema with links, like the community profile", () => {
    expect(schema.marks.link).toBeDefined();
    expect(schema.nodes.heading).toBeDefined();
    expect(schema.nodes.codeBlock).toBeUndefined();
  });

  it("inserts a mention as a profile link followed by a space", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hi @car" }] }],
    });
    let state = EditorState.create({ schema, doc });
    state = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)));
    const end = state.selection.from;
    const tr = insertMention(
      state,
      { from: end - 4, to: end },
      { id: "acc_1", name: "Carol Cook" },
    );
    expect(tr).not.toBeNull();
    const json = state.apply(tr!).doc.toJSON();
    expect(json.content[0].content).toEqual([
      { type: "text", text: "Hi " },
      {
        type: "text",
        text: "@Carol Cook",
        marks: [
          {
            type: "link",
            attrs: expect.objectContaining({ href: "/dashboard/members/acc_1" }),
          },
        ],
      },
      { type: "text", text: " " },
    ]);
    const content = JSON.stringify(json);
    expect(extractMentionIds(content)).toEqual(["acc_1"]);
    // What the editor saves is still plain community text.
    expect(validateContent(communityTextProfile, json).diagnostics).toEqual([]);
  });
});

describe("communityContentForReaders", () => {
  const stored = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "@Old",
            marks: [{ type: "link", attrs: { href: "/dashboard/members/a" } }],
          },
        ],
      },
    ],
  });

  it("shows current names from the API", () => {
    const doc = communityContentForReaders(stored, [
      { id: "a", name: "New", profileVisible: false },
    ]);
    expect(doc?.content[0]).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "@New", marks: [{ type: "bold" }] }],
    });
  });

  it("turns @[Name](id) tokens in plain text into mentions, and leaves other text", () => {
    expect(communityContentForReaders("Hi @[Ann](a)", [])?.type).toBe("doc");
    expect(communityContentForReaders("Just text", [])).toBeNull();
  });
});

describe("nextMentionIndex", () => {
  it("wraps around the list", () => {
    expect(nextMentionIndex(0, 1, 3)).toBe(1);
    expect(nextMentionIndex(2, 1, 3)).toBe(0);
    expect(nextMentionIndex(0, -1, 3)).toBe(2);
    expect(nextMentionIndex(0, 1, 0)).toBe(0);
  });
});
