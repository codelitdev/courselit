import { describe, expect, it } from "bun:test";
import { createDraftSaves, DRAFT_SAVED, type DraftSavesState } from "./draft-saves";

/** Saves against a server the test can take offline or make refuse a part. */
function setup() {
  const sent: Array<[string, unknown]> = [];
  const failing = new Set<string>();
  let state: DraftSavesState = DRAFT_SAVED;
  const saves = createDraftSaves({
    async send(part, value) {
      await Promise.resolve();
      if (failing.has(part)) throw new Error(`${part} refused`);
      sent.push([part, value]);
    },
    onState: (next) => {
      state = next;
    },
  });
  return { saves, sent, failing, state: () => state };
}

describe("createDraftSaves", () => {
  it("saves an edit and reports it saved", async () => {
    const { saves, sent, state } = setup();
    saves.save("content", "a");
    expect(state()).toEqual({ saving: true, unsaved: true, errors: {} });
    expect(await saves.flush()).toBe(true);
    expect(sent).toEqual([["content", "a"]]);
    expect(state()).toEqual(DRAFT_SAVED);
  });

  it("keeps an edit whose save failed and sends it on the next flush", async () => {
    const { saves, sent, failing, state } = setup();
    failing.add("content");
    saves.save("content", "new text");
    expect(await saves.flush()).toBe(false);
    expect(state()).toEqual({
      saving: false,
      unsaved: true,
      errors: { content: "content refused" },
    });
    failing.clear();
    expect(await saves.flush()).toBe(true);
    expect(sent).toEqual([["content", "new text"]]);
    expect(state()).toEqual(DRAFT_SAVED);
  });

  it("saves the other parts when one is refused, and keeps saying which failed", async () => {
    const { saves, sent, failing, state } = setup();
    failing.add("slug");
    saves.save("slug", "taken");
    saves.save("title", "Hello");
    expect(await saves.flush()).toBe(false);
    expect(sent).toEqual([["title", "Hello"]]);
    expect(state().errors).toEqual({ slug: "slug refused" });
  });

  it("sends only the latest value of a part edited while it was being saved", async () => {
    const { saves, sent } = setup();
    saves.save("content", "a");
    saves.save("content", "b");
    saves.save("content", "c");
    await saves.flush();
    expect(sent).toEqual([
      ["content", "a"],
      ["content", "c"],
    ]);
  });

  it("sends a newer edit, not the refused one, after a failure", async () => {
    const { saves, sent, failing } = setup();
    failing.add("content");
    saves.save("content", "too long");
    await saves.flush();
    failing.clear();
    saves.save("content", "shorter");
    expect(await saves.flush()).toBe(true);
    expect(sent).toEqual([["content", "shorter"]]);
  });

  it("forgets dropped and cleared edits", async () => {
    const { saves, sent, failing, state } = setup();
    failing.add("slug").add("content");
    saves.save("slug", "taken");
    saves.save("content", "x");
    await saves.flush();
    saves.drop("slug");
    expect(state()).toMatchObject({
      unsaved: true,
      errors: { content: "content refused" },
    });
    saves.clear();
    expect(state()).toEqual(DRAFT_SAVED);
    failing.clear();
    expect(await saves.flush()).toBe(true);
    expect(sent).toEqual([]);
  });
});
