/**
 * Reads and writes `.env` in the syntax Docker Compose reads. A re-run of
 * `install` keeps every variable the user added by hand, so the parser
 * returns all of them and `renderEnvFile` appends the ones it doesn't manage.
 */

export type EnvMap = Map<string, string>;

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseEnvFile(text: string): EnvMap {
  const env: EnvMap = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    env.set(match[1]!, parseValue(match[2]!));
  }
  return env;
}

function parseValue(raw: string): string {
  if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    return end === -1 ? raw.slice(1) : raw.slice(1, end);
  }
  if (raw.startsWith('"')) {
    let out = "";
    for (let i = 1; i < raw.length; i++) {
      const ch = raw[i]!;
      if (ch === "\\" && i + 1 < raw.length) {
        const next = raw[++i]!;
        out += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
      } else if (ch === '"') {
        break;
      } else {
        out += ch;
      }
    }
    return out;
  }
  // Unquoted: a ` #` starts a comment, as in Compose.
  const comment = raw.search(/\s#/);
  return (comment === -1 ? raw : raw.slice(0, comment)).trim();
}

/** Quotes a value so Compose reads it back exactly, without interpolation. */
export function quoteEnvValue(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error("A .env value must be on one line.");
  if (/^[A-Za-z0-9_./:@+,=-]*$/.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  return `"${value.replace(/[\\"$]/g, (ch) => `\\${ch}`)}"`;
}

export interface EnvSection {
  /** Comment lines written above the section, without the leading `# `. */
  comment: string[];
  entries: [key: string, value: string][];
}

export function renderEnvFile(
  header: string[],
  sections: EnvSection[],
  existing: EnvMap = new Map(),
): string {
  const managed = new Set<string>();
  const lines = header.map((line) => `# ${line}`.trimEnd());
  for (const section of sections) {
    lines.push("");
    for (const line of section.comment) lines.push(`# ${line}`.trimEnd());
    for (const [key, value] of section.entries) {
      if (!KEY.test(key)) throw new Error(`Invalid .env key ${key}`);
      managed.add(key);
      lines.push(`${key}=${quoteEnvValue(value)}`);
    }
  }
  const kept = [...existing].filter(([key]) => !managed.has(key));
  if (kept.length > 0) {
    lines.push("", "# Added by hand. `courselit install` keeps these as they are.");
    for (const [key, value] of kept) lines.push(`${key}=${quoteEnvValue(value)}`);
  }
  return `${lines.join("\n")}\n`;
}
