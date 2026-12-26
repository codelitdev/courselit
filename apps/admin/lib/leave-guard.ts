/** No React, so it is unit-tested; `UnsavedChangesGuard` shows the prompt. */

export type LinkClick = {
  href: string;
  target?: string | null;
  download?: boolean;
  button: number;
  modified: boolean;
};

/**
 * Whether following a link leaves the page inside the app, which the browser
 * doesn't warn about. New tabs keep the page open, a link to a place on the
 * page stays on it, and other sites are covered by `beforeunload`.
 */
export function leavesPage(click: LinkClick, current: string): boolean {
  if (click.button !== 0 || click.modified || click.download) return false;
  if (click.target && click.target !== "_self") return false;
  const from = new URL(current);
  let to: URL;
  try {
    to = new URL(click.href, from);
  } catch {
    return false;
  }
  if (to.origin !== from.origin) return false;
  return to.pathname !== from.pathname || to.search !== from.search;
}

/** Saves the edits; resolves to false when saving failed. */
export type SaveEdits = () => Promise<boolean>;

/** The parts of the open page with unsaved edits, each with its own save. */
export function createUnsavedEdits() {
  const parts = new Set<SaveEdits>();
  return {
    add(save: SaveEdits): () => void {
      parts.add(save);
      return () => {
        parts.delete(save);
      };
    },
    any: () => parts.size > 0,
    /** Saves the parts one after another; false when any wasn't saved. */
    async saveAll(): Promise<boolean> {
      let saved = true;
      for (const save of [...parts]) {
        if (!(await save().catch(() => false))) saved = false;
      }
      return saved;
    },
  };
}
