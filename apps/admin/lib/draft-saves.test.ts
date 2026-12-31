import { describe, expect, it } from "bun:test";
import {
  createDraftSaves,
  DRAFT_SAVED,
  DraftConflictError,
  type DraftSavesState,
} from "./draft-saves";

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
      return { contentVersion: sent.length };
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
    expect(state()).toEqual({
      saving: true,
      unsaved: true,
      conflict: false,
      errors: {},
    });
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
      conflict: false,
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

  it("forgets dropped edits, and all of them on a reset", async () => {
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
    saves.reset();
    expect(state()).toEqual(DRAFT_SAVED);
    failing.clear();
    expect(await saves.flush()).toBe(true);
    expect(sent).toEqual([]);
  });
});

/** One draft on a server that checks versions like the API, open in an editor. */
function openDraft() {
  const server = { version: 1, draft: {} as Record<string, unknown>, live: null as unknown };
  const online = { value: true };
  let state: DraftSavesState = DRAFT_SAVED;
  /** The API: a request based on another version is refused whole. */
  const write = async (expected: number | undefined, change: () => void) => {
    await Promise.resolve();
    if (!online.value) throw new Error("offline");
    if (expected !== undefined && expected !== server.version) {
      throw new DraftConflictError("changed elsewhere");
    }
    change();
    return { contentVersion: server.version };
  };
  const set = (part: string, value: unknown) => () => {
    server.draft = { ...server.draft, [part]: value };
    server.version += 1;
  };
  const saves = createDraftSaves({
    send: (part, value, expected) => write(expected, set(part, value)),
    onState: (next) => {
      state = next;
    },
  });
  saves.reset(server.version);
  return {
    saves,
    server,
    online,
    state: () => state,
    editElsewhere: (part: string, value: unknown) => write(undefined, set(part, value)),
    publish: () =>
      saves.publish((expected) =>
        write(expected, () => {
          server.live = server.draft;
        }),
      ),
    discard: () =>
      saves.discard((expected) =>
        write(expected, () => {
          server.draft = {};
          server.version += 1;
        }),
      ),
  };
}

const CONFLICT = { saving: false, unsaved: true, conflict: true, errors: {} };

describe("createDraftSaves versions", () => {
  it("never conflicts with its own saves, however many are queued", async () => {
    const { saves, server, state } = openDraft();
    saves.save("title", "T");
    saves.save("content", "a");
    saves.save("excerpt", "e");
    saves.save("content", "b");
    expect(await saves.flush()).toBe(true);
    saves.save("content", "c");
    expect(await saves.flush()).toBe(true);
    expect(server).toMatchObject({
      version: 5,
      draft: { title: "T", excerpt: "e", content: "c" },
    });
    expect(state()).toEqual(DRAFT_SAVED);
  });

  it("stops saving, and doesn't overwrite, when the draft was changed elsewhere", async () => {
    const { saves, server, state, editElsewhere, publish, discard } = openDraft();
    await editElsewhere("content", "theirs");
    saves.save("content", "mine");
    expect(await saves.flush()).toBe(false);
    expect(state()).toEqual(CONFLICT);

    // Later edits, retries, publishing and discarding send nothing either.
    saves.save("content", "mine again");
    expect(await saves.flush()).toBe(false);
    expect(await publish()).toBeNull();
    expect(await discard()).toBeNull();
    expect(server).toEqual({ version: 2, draft: { content: "theirs" }, live: null });
    expect(state()).toEqual(CONFLICT);
  });

  it("refuses to publish a draft changed elsewhere since the last save", async () => {
    const { saves, server, state, editElsewhere, publish } = openDraft();
    saves.save("content", "mine");
    await saves.flush();
    await editElsewhere("title", "theirs");
    expect(await publish()).toBeNull();
    expect(server.live).toBeNull();
    expect(state()).toEqual(CONFLICT);
  });

  it("saves pending edits before publishing, and later ones after it", async () => {
    const { saves, server, publish } = openDraft();
    saves.save("content", "a");
    const published = publish();
    // Typed while the publish waits, then while it is in flight.
    await Promise.resolve();
    saves.save("title", "typed meanwhile");
    expect(await published).not.toBeNull();
    saves.save("title", "typed after");
    expect(await saves.flush()).toBe(true);
    expect(server.live).toMatchObject({ content: "a" });
    expect(server.draft).toEqual({ content: "a", title: "typed after" });
  });

  it("keeps an edit made while the publish is in flight, without a conflict", async () => {
    const { saves, server, state } = openDraft();
    const published = await saves.publish(async (expected) => {
      saves.save("content", "typed meanwhile");
      await new Promise((resolve) => setTimeout(resolve, 5));
      // The edit waits: it didn't move the version the publish is based on.
      expect(server.version).toBe(expected!);
      return { contentVersion: server.version };
    });
    expect(published).not.toBeNull();
    expect(await saves.flush()).toBe(true);
    expect(server.draft).toEqual({ content: "typed meanwhile" });
    expect(state()).toEqual(DRAFT_SAVED);
  });

  it("doesn't publish while an edit can't be saved, and says why (#1390)", async () => {
    const { saves, server, online, state, publish } = openDraft();
    online.value = false;
    saves.save("content", "mine");
    expect(await publish()).toBeNull();
    expect(server.live).toBeNull();
    expect(state()).toMatchObject({ unsaved: true, errors: { content: "offline" } });
    online.value = true;
    expect(await publish()).not.toBeNull();
    expect(server.live).toEqual({ content: "mine" });
  });

  it("goes on from the version a discard leaves, dropping unsaved edits", async () => {
    const { saves, server, state, discard } = openDraft();
    saves.save("content", "a");
    expect(await discard()).toEqual({ contentVersion: 3 });
    expect(server.draft).toEqual({});
    expect(state()).toEqual(DRAFT_SAVED);
    saves.save("content", "b");
    expect(await saves.flush()).toBe(true);
    expect(server.draft).toEqual({ content: "b" });
  });

  it("passes on why a publish failed, and can publish again", async () => {
    const { online, publish, state } = openDraft();
    online.value = false;
    await expect(publish()).rejects.toThrow("offline");
    expect(state()).toEqual(DRAFT_SAVED);
    online.value = true;
    expect(await publish()).not.toBeNull();
  });

  it("saves again once the latest draft is loaded", async () => {
    const { saves, server, state, editElsewhere } = openDraft();
    await editElsewhere("content", "theirs");
    saves.save("content", "mine");
    await saves.flush();
    saves.reset(server.version);
    expect(state()).toEqual(DRAFT_SAVED);
    saves.save("content", "both");
    expect(await saves.flush()).toBe(true);
    expect(server.draft).toEqual({ content: "both" });
  });
});
