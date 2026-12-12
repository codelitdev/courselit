/**
 * A key's stored prefix, short enough for one table line:
 * "cl_live_key_0123…89abcdef". The full prefix goes in the cell's title.
 */
export function shortApiKeyPrefix(prefix: string): string {
  const head = 16;
  const tail = 8;
  return prefix.length <= head + tail + 1
    ? prefix
    : `${prefix.slice(0, head)}…${prefix.slice(-tail)}`;
}
