export type ByteRange = { start: number; /** Inclusive. */ end: number };

/**
 * The part of a `size`-byte file a `Range` header asks for. Null means send
 * the whole file: there is no header, it is malformed, or it asks for several
 * ranges, which a server may ignore.
 */
export function parseByteRange(
  header: string | null,
  size: number,
): ByteRange | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? "");
  if (!match) return null;
  const [, first, last] = match;
  if (!first) {
    if (!last) return null;
    const length = Math.min(Number(last), size);
    return length === 0 ? "unsatisfiable" : { start: size - length, end: size - 1 };
  }
  const start = Number(first);
  const end = last ? Number(last) : size - 1;
  if (last && end < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}
