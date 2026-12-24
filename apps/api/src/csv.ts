type Row = Record<string, unknown>;

/** One CSV cell: quoted when needed, and neutralised when a spreadsheet would run it as a formula. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text =
    typeof value === "string"
      ? value
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The lines of `toCsv`, each with its line end. */
export function* csvLines(rows: ReadonlyArray<Row>): Generator<string> {
  if (rows.length === 0) return;
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  }
  yield `${columns.map(csvCell).join(",")}\r\n`;
  for (const row of rows)
    yield `${columns.map((key) => csvCell(row[key])).join(",")}\r\n`;
}

/** Rows as CSV (RFC 4180, CRLF), with a header from the union of their keys. */
export function toCsv(rows: ReadonlyArray<Row>): string {
  return [...csvLines(rows)].join("");
}
