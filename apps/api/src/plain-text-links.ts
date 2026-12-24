/** `scheme://…`, `mailto:…` and `www.…`, up to the next space or bracket. */
const ADDRESS = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bmailto:|\bwww[.。．｡])[^\s()[\]<>]+/giu;
const EMAIL = /[^\s@<>()[\]]+@[^\s@<>()[\]]+[.。．｡][^\s@<>()[\]]+/gu;
/** `example.com`, which mail apps link too, with what follows it. */
const HOSTNAME =
  /(?<![\p{L}\p{N}])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?[.。．｡])+(?:xn--[a-z0-9-]+|\p{L}{2,24}))(?![\p{L}\p{N}])((?::\d+)?[/?#]\S*)?/gu;

/**
 * Text with nothing a mail app turns into a link. Web and email addresses are
 * taken out. A bare name with dots in it may be ordinary words ("Node.js", or
 * a missing space after a full stop), so it stays, with a space after each
 * dot.
 */
export function withoutLinks(text: string): string {
  return text
    .replace(ADDRESS, "")
    .replace(EMAIL, "")
    .replace(HOSTNAME, (_match, name: string, path: string | undefined) =>
      path ? "" : name.replace(/[.。．｡]/gu, "$& "),
    )
    .replace(/\(\s*\)|\[\s*\]|<\s*>/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "");
}
