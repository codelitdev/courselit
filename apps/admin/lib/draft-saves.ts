/**
 * Background saves of a draft (a blog post, a page). Saves run one at a time,
 * and an edit whose save failed is kept until it is saved, so publishing can
 * send it first instead of going live without it. No React, so it is
 * unit-tested.
 */
export type DraftSavesState = {
  saving: boolean;
  /** Edits are waiting: in flight, or refused. */
  unsaved: boolean;
  /** Why the last save of each part failed, by part. */
  errors: Readonly<Record<string, string>>;
};

export const DRAFT_SAVED: DraftSavesState = {
  saving: false,
  unsaved: false,
  errors: {},
};

export type DraftSaves = {
  /** Saves one part of the draft; a newer value replaces one still waiting. */
  save(part: string, value: unknown): void;
  /** Sends everything unsaved, refused edits included; false when some isn't saved. */
  flush(): Promise<boolean>;
  /** Forgets one part, e.g. when it's back to its saved value. */
  drop(part: string): void;
  /** Forgets every unsaved edit (a discarded draft). */
  clear(): void;
};

export function createDraftSaves(options: {
  /** Saves one part; throws with a message to show when it can't. */
  send(part: string, value: unknown): Promise<void>;
  onState?(state: DraftSavesState): void;
}): DraftSaves {
  const unsent = new Map<string, unknown>();
  const errors = new Map<string, string>();
  /** Parts refused in the current run; tried again on the next one. */
  const refused = new Set<string>();
  let running: Promise<void> | null = null;

  const report = (saving: boolean) =>
    options.onState?.({
      saving,
      unsaved: saving || unsent.size > 0,
      errors: Object.fromEntries(errors),
    });

  async function run() {
    refused.clear();
    for (;;) {
      const part = [...unsent.keys()].find((key) => !refused.has(key));
      if (part === undefined) break;
      const value = unsent.get(part);
      unsent.delete(part);
      report(true);
      try {
        await options.send(part, value);
        errors.delete(part);
      } catch (caught) {
        errors.set(part, caught instanceof Error ? caught.message : "Unable to save.");
        // An edit made meanwhile replaces the refused one and is sent next.
        if (!unsent.has(part)) {
          unsent.set(part, value);
          refused.add(part);
        }
      }
    }
    running = null;
    report(false);
  }

  return {
    save(part, value) {
      unsent.set(part, value);
      refused.delete(part);
      running ??= run();
    },
    async flush() {
      while (running) await running;
      if (unsent.size > 0) {
        running ??= run();
        await running;
      }
      return unsent.size === 0;
    },
    drop(part) {
      unsent.delete(part);
      errors.delete(part);
      report(running !== null);
    },
    clear() {
      unsent.clear();
      errors.clear();
      report(running !== null);
    },
  };
}
