import { type Clock, createPublicId } from "@codelitdev/platform";
import type { CodeSnippet, CodeSnippetInput } from "@courselit/api-contract";

/** Prefix of a code snippet's id (`snp_...`). */
export const CODE_SNIPPET_ID_PREFIX = "snp";

/**
 * The snippet list as it is stored, from a validated update: names trimmed,
 * the order kept (it is the injection order), and a new id for every snippet
 * that has none. The contract already rejects repeated ids; a repeat that
 * gets here anyway keeps its first occurrence's id and the later one gets a
 * new id, so ids stay unique.
 */
export function normalizeCodeSnippets(
  input: readonly CodeSnippetInput[],
  newId: () => string,
): CodeSnippet[] {
  const seen = new Set<string>();
  return input.map((snippet) => {
    let id = snippet.id;
    if (!id || seen.has(id)) {
      do id = newId();
      while (seen.has(id));
    }
    seen.add(id);
    return {
      id,
      name: snippet.name.trim(),
      code: snippet.code,
      location: snippet.location,
      category: snippet.category,
    };
  });
}

export function newCodeSnippetId(clock: Clock): string {
  return createPublicId(CODE_SNIPPET_ID_PREFIX, clock);
}

/** Whether there is any code to inject. */
export function hasCodeSnippets(snippets: readonly CodeSnippet[]): boolean {
  return snippets.some((snippet) => snippet.code.trim().length > 0);
}
