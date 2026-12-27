/**
 * Background saves of a draft (a blog post, a page). Saves run one at a time,
 * and an edit whose save failed is kept until it is saved, so publishing can
 * send it first instead of going live without it. Each request names the
 * `contentVersion` it is based on; when the draft was changed elsewhere,
 * saving stops for good, so nobody's work is overwritten silently. No React,
 * so it is unit-tested.
 */
export type DraftSavesState = {
  saving: boolean;
  /** Edits are waiting: in flight, or refused. */
  unsaved: boolean;
  /** Someone else changed the draft; nothing is sent until it is reloaded. */
  conflict: boolean;
  /** Why the last save of each part failed, by part. */
  errors: Readonly<Record<string, string>>;
};

export const DRAFT_SAVED: DraftSavesState = {
  saving: false,
  unsaved: false,
  conflict: false,
  errors: {},
};

/** Thrown by a request the API refused because the draft was changed elsewhere. */
export class DraftConflictError extends Error {}

/** What a request answers with: the draft's version after it. */
type Versioned = { contentVersion: number };

export type DraftSaves = {
  /** Saves one part of the draft; a newer value replaces one still waiting. */
  save(part: string, value: unknown): void;
  /** Sends everything unsaved, refused edits included; false when some isn't saved. */
  flush(): Promise<boolean>;
  /**
   * Saves everything, then sends `request` (a publish) with no save running
   * beside it; edits made meanwhile are saved after it. Null when it wasn't
   * sent because some edit isn't saved, or the draft was changed elsewhere.
   */
  publish<T extends Versioned>(
    request: (expectedContentVersion: number | undefined) => Promise<T>,
  ): Promise<T | null>;
  /**
   * Like `publish` for a request that throws the draft away: refused edits
   * don't stop it, and once it succeeds every unsaved edit is forgotten.
   */
  discard<T extends Versioned>(
    request: (expectedContentVersion: number | undefined) => Promise<T>,
  ): Promise<T | null>;
  /** Forgets one part, e.g. when it's back to its saved value. */
  drop(part: string): void;
  /** Starts over from a loaded draft: forgets unsaved edits and any conflict. */
  reset(contentVersion?: number): void;
};

export function createDraftSaves(options: {
  /** Saves one part; throws with a message to show when it can't. */
  send(
    part: string,
    value: unknown,
    expectedContentVersion: number | undefined,
  ): Promise<Versioned>;
  onState?(state: DraftSavesState): void;
}): DraftSaves {
  const unsent = new Map<string, unknown>();
  const errors = new Map<string, string>();
  /** Parts refused in the current run; tried again on the next one. */
  const refused = new Set<string>();
  let version: number | undefined;
  let conflict = false;
  /** Changes with every reset, so an older request's answer is ignored. */
  let generation = 0;
  let running: Promise<void> | null = null;

  const report = (saving: boolean) =>
    options.onState?.({
      saving,
      unsaved: saving || conflict || unsent.size > 0,
      conflict,
      errors: Object.fromEntries(errors),
    });

  function stopForConflict() {
    conflict = true;
    unsent.clear();
    errors.clear();
  }

  async function run() {
    refused.clear();
    for (;;) {
      const part = [...unsent.keys()].find((key) => !refused.has(key));
      if (part === undefined) break;
      const value = unsent.get(part);
      unsent.delete(part);
      report(true);
      const started = generation;
      try {
        const saved = await options.send(part, value, version);
        if (started !== generation) continue;
        version = saved.contentVersion;
        errors.delete(part);
      } catch (caught) {
        if (started !== generation) continue;
        if (caught instanceof DraftConflictError) {
          stopForConflict();
          break;
        }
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

  async function flush() {
    while (running) await running;
    if (unsent.size > 0) {
      running ??= run();
      await running;
    }
    return !conflict && unsent.size === 0;
  }

  async function sendAlone<T extends Versioned>(
    request: (expectedContentVersion: number | undefined) => Promise<T>,
    discards: boolean,
  ): Promise<T | null> {
    let saved = await flush();
    // A save that began just now goes first.
    while (running) saved = await flush();
    if (conflict || (!saved && !discards)) return null;
    const started = generation;
    let finish = () => {};
    running = new Promise((resolve) => {
      finish = resolve;
    });
    try {
      const result = await request(version);
      if (started === generation) {
        version = result.contentVersion;
        if (discards) {
          unsent.clear();
          errors.clear();
        }
      }
      return result;
    } catch (caught) {
      if (!(caught instanceof DraftConflictError)) throw caught;
      if (started === generation) stopForConflict();
      return null;
    } finally {
      running = null;
      if (unsent.size > 0) running = run();
      else report(false);
      finish();
    }
  }

  return {
    save(part, value) {
      if (conflict) return;
      unsent.set(part, value);
      refused.delete(part);
      running ??= run();
    },
    flush,
    publish: (request) => sendAlone(request, false),
    discard: (request) => sendAlone(request, true),
    drop(part) {
      unsent.delete(part);
      errors.delete(part);
      report(running !== null);
    },
    reset(contentVersion) {
      generation += 1;
      version = contentVersion;
      conflict = false;
      unsent.clear();
      errors.clear();
      report(running !== null);
    },
  };
}
