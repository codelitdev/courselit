/**
 * What the admin typed into "Set up SSO", kept while they sign in again. The
 * API asks for a recent sign-in before creating a connection, and signing in
 * again leaves the page, so without this the form came back empty (#1090).
 * Session storage: the draft stays in this tab and is gone when it closes.
 */
export type SsoCreateDraft = {
  displayName: string;
  metadataXml: string;
  entityId: string;
};

export const SSO_CREATE_DRAFT_KEY = "courselit:sso-create-draft";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function saveSsoCreateDraft(
  storage: DraftStorage | null,
  draft: SsoCreateDraft,
): void {
  try {
    storage?.setItem(SSO_CREATE_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage can be full or blocked; the admin types it again.
  }
}

/** The saved draft, once: reading it removes it. Null when there is none or it is unreadable. */
export function takeSsoCreateDraft(
  storage: DraftStorage | null,
): SsoCreateDraft | null {
  try {
    const raw = storage?.getItem(SSO_CREATE_DRAFT_KEY);
    if (!raw) return null;
    storage?.removeItem(SSO_CREATE_DRAFT_KEY);
    const value = JSON.parse(raw) as Partial<Record<keyof SsoCreateDraft, unknown>>;
    const text = (field: unknown) => (typeof field === "string" ? field : "");
    const draft = {
      displayName: text(value.displayName),
      metadataXml: text(value.metadataXml),
      entityId: text(value.entityId),
    };
    return draft.displayName || draft.metadataXml || draft.entityId ? draft : null;
  } catch {
    return null;
  }
}

/** `window.sessionStorage`, or null where it can't be used. */
export function sessionDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
