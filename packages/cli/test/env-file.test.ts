import { describe, expect, test } from "bun:test";
import { parseEnvFile, quoteEnvValue, renderEnvFile } from "../src/env-file.ts";

describe(".env files", () => {
  const values = [
    "plain",
    "",
    "with space",
    "Example <a@example.com>",
    `p'a$s"w\\rd`,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal value
    "$HOME ${X} $$",
    "hash # not a comment",
    "base64+/=",
  ];

  test.each(values)("round-trips %p", (value) => {
    const text = renderEnvFile([], [{ comment: [], entries: [["KEY", value]] }]);
    expect(parseEnvFile(text).get("KEY")).toBe(value);
  });

  test("refuses values on more than one line", () => {
    expect(() => quoteEnvValue("a\nb")).toThrow();
  });

  test("reads the forms people write by hand", () => {
    const env = parseEnvFile(
      [
        "# comment",
        "A=1 # note",
        "export B='x y'",
        'C="q\\"uote"',
        "D=",
        "not a line",
      ].join("\n"),
    );
    expect([...env]).toEqual([
      ["A", "1"],
      ["B", "x y"],
      ["C", 'q"uote'],
      ["D", ""],
    ]);
  });

  test("keeps variables it doesn't manage, after the managed ones", () => {
    const existing = parseEnvFile("MANAGED=old\nEXTRA='kept value'\n");
    const text = renderEnvFile(
      ["header"],
      [{ comment: ["s"], entries: [["MANAGED", "new"]] }],
      existing,
    );
    const env = parseEnvFile(text);
    expect(env.get("MANAGED")).toBe("new");
    expect(env.get("EXTRA")).toBe("kept value");
    expect(text.indexOf("MANAGED=")).toBeLessThan(text.indexOf("EXTRA="));
  });
});
