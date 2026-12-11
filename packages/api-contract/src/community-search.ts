/**
 * Text helpers for community search, shared by the API (snippets) and the
 * learner site (highlighting). The search itself is Postgres full-text search
 * with the language-neutral `simple` configuration (apps/api/src/community-search.ts).
 */

/** Longest snippet, in characters, before ellipses. */
export const COMMUNITY_SEARCH_SNIPPET_LENGTH = 200;

/** Characters of context kept before the first match. */
const SNIPPET_LEAD = 60;

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const NON_WORD = /[^\p{L}\p{N}]+/u;

/**
 * The words of a post or comment body: the "text" strings of the editor's JSON
 * document, or the body itself for older plain-text bodies. Mirrors the
 * `community_search_text` SQL function that the search indexes use.
 */
export function communitySearchText(content: string): string {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return content;
  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    return content;
  }
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "text" && typeof value === "string") parts.push(value);
      else visit(value);
    }
  };
  visit(doc);
  return parts.join(" ");
}

/**
 * The words a search looks for, lower-cased, to find and highlight in results.
 * Words after `-` are left out (the search excludes them), and so is `or`
 * between alternatives. Quotes only group a phrase, so their words count.
 */
export function communitySearchTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const match of query.matchAll(/(-?)"([^"]*)"?|(-?)([^\s"]+)/g)) {
    const excluded = (match[1] ?? match[3]) === "-";
    const chunk = match[2] ?? match[4] ?? "";
    if (excluded) continue;
    if (match[4] !== undefined && chunk.toLowerCase() === "or") continue;
    for (const word of chunk.split(NON_WORD)) {
      if (word) terms.add(word.toLocaleLowerCase());
    }
  }
  return [...terms];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches a whole word that starts with a term, as the search matches. */
function termPattern(terms: readonly string[]): RegExp | null {
  const words = terms.filter((term) => WORD_CHARACTER.test(term));
  if (words.length === 0) return null;
  // Longest first, so "react" wins over "re" at the same place.
  const alternatives = [...words]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})[\\p{L}\\p{N}]*`, "giu");
}

/**
 * About {@link COMMUNITY_SEARCH_SNIPPET_LENGTH} characters of `text` around its
 * first matching word, with whitespace collapsed and "…" where text was cut.
 * Without a match it is the start of the text.
 */
export function communitySearchSnippet(
  text: string,
  terms: readonly string[],
  length = COMMUNITY_SEARCH_SNIPPET_LENGTH,
): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= length) return flat;
  const pattern = termPattern(terms);
  const found = pattern ? pattern.exec(flat) : null;
  let start = found ? Math.max(0, found.index - SNIPPET_LEAD) : 0;
  if (start > 0) {
    // Start at a word, not in the middle of one.
    const space = flat.indexOf(" ", start);
    start = space === -1 || space >= (found?.index ?? 0) ? start : space + 1;
  }
  let end = Math.min(flat.length, start + length);
  if (end < flat.length) {
    const space = flat.lastIndexOf(" ", end);
    if (space > start) end = space;
  }
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}

/** `text` cut into pieces, with the pieces that match a search term marked. */
export function communitySearchHighlights(
  text: string,
  terms: readonly string[],
): Array<{ text: string; match: boolean }> {
  const pattern = termPattern(terms);
  if (!pattern || !text) return text ? [{ text, match: false }] : [];
  const pieces: Array<{ text: string; match: boolean }> = [];
  let last = 0;
  for (const found of text.matchAll(pattern)) {
    const index = found.index ?? 0;
    if (index > last) pieces.push({ text: text.slice(last, index), match: false });
    pieces.push({ text: found[0], match: true });
    last = index + found[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), match: false });
  return pieces;
}
