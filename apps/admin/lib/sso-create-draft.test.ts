import { describe, expect, it } from "bun:test";
import {
  SSO_CREATE_DRAFT_KEY,
  saveSsoCreateDraft,
  takeSsoCreateDraft,
} from "./sso-create-draft";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    items,
  };
}

const draft = { displayName: "QA SSO", metadataXml: "<x/>", entityId: "" };

describe("SSO create draft (#1090)", () => {
  it("gives back what was saved, once", () => {
    const storage = memoryStorage();
    saveSsoCreateDraft(storage, draft);
    expect(takeSsoCreateDraft(storage)).toEqual(draft);
    expect(takeSsoCreateDraft(storage)).toBeNull();
  });

  it("is null when nothing, an empty form or something unreadable was saved", () => {
    const storage = memoryStorage();
    expect(takeSsoCreateDraft(storage)).toBeNull();
    saveSsoCreateDraft(storage, { displayName: "", metadataXml: "", entityId: "" });
    expect(takeSsoCreateDraft(storage)).toBeNull();
    storage.setItem(SSO_CREATE_DRAFT_KEY, "{not json");
    expect(takeSsoCreateDraft(storage)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it("keeps only text fields", () => {
    const storage = memoryStorage();
    storage.setItem(
      SSO_CREATE_DRAFT_KEY,
      JSON.stringify({ displayName: "A", metadataXml: 5 }),
    );
    expect(takeSsoCreateDraft(storage)).toEqual({
      displayName: "A",
      metadataXml: "",
      entityId: "",
    });
  });

  it("does nothing without storage, or when storage throws", () => {
    expect(takeSsoCreateDraft(null)).toBeNull();
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
    };
    expect(() => saveSsoCreateDraft(broken, draft)).not.toThrow();
    expect(takeSsoCreateDraft(broken)).toBeNull();
  });
});
