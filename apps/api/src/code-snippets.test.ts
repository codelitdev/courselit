import { describe, expect, it } from "bun:test";
import {
  CODE_SNIPPET_LIMITS,
  CODE_SNIPPET_LOCATIONS,
  MCP_HIGH_IMPACT_OPERATIONS,
  updateSchoolCodeInjectionBodySchema,
} from "@courselit/api-contract";
import {
  CODE_SNIPPET_LIMITS as SHARED_LIMITS,
  SNIPPET_LOCATIONS as SHARED_LOCATIONS,
} from "@frontlit/page-builder/consent/core";
import { hasCodeSnippets, normalizeCodeSnippets } from "./code-snippets.js";

const valid = {
  name: "Google Analytics",
  code: "<script>gtag()</script>",
  location: "head",
  category: "analytics",
} as const;

const parse = (codeSnippets: unknown) =>
  updateSchoolCodeInjectionBodySchema.safeParse({ codeSnippets });

describe("code snippet validation", () => {
  it("uses the shared consent package's limits and locations", () => {
    expect(CODE_SNIPPET_LIMITS).toEqual(SHARED_LIMITS);
    expect([...CODE_SNIPPET_LOCATIONS]).toEqual([...SHARED_LOCATIONS]);
  });

  it("accepts an empty list and up to 30 snippets", () => {
    expect(parse([]).success).toBe(true);
    expect(parse(Array.from({ length: 30 }, () => valid)).success).toBe(true);
    expect(parse(Array.from({ length: 31 }, () => valid)).success).toBe(false);
  });

  it("requires a name, trimmed, of at most 100 characters", () => {
    expect(parse([{ ...valid, name: "" }]).success).toBe(false);
    expect(parse([{ ...valid, name: "   " }]).success).toBe(false);
    expect(parse([{ ...valid, name: "x".repeat(101) }]).success).toBe(false);
    const trimmed = parse([{ ...valid, name: `  ${"x".repeat(100)}  ` }]);
    expect(trimmed.success).toBe(true);
    expect(trimmed.data?.codeSnippets[0]?.name).toBe("x".repeat(100));
  });

  it("requires code that isn't blank, of at most 16384 characters", () => {
    expect(parse([{ ...valid, code: "" }]).success).toBe(false);
    expect(parse([{ ...valid, code: " \n\t " }]).success).toBe(false);
    expect(parse([{ ...valid, code: "x".repeat(16_384) }]).success).toBe(true);
    expect(parse([{ ...valid, code: "x".repeat(16_385) }]).success).toBe(false);
  });

  it("accepts only head or body, and one of the four categories", () => {
    expect(parse([{ ...valid, location: "body" }]).success).toBe(true);
    expect(parse([{ ...valid, location: "footer" }]).success).toBe(false);
    for (const category of ["necessary", "preferences", "analytics", "marketing"]) {
      expect(parse([{ ...valid, category }]).success).toBe(true);
    }
    expect(parse([{ ...valid, category: "statistics" }]).success).toBe(false);
    expect(parse([{ ...valid, category: ["analytics", "marketing"] }]).success).toBe(
      false,
    );
    expect(parse([{ ...valid, category: undefined }]).success).toBe(false);
  });

  it("takes optional ids, but no repeats and nothing that isn't a plain id", () => {
    expect(parse([{ ...valid, id: "snp_1" }, valid]).success).toBe(true);
    expect(
      parse([
        { ...valid, id: "snp_1" },
        { ...valid, id: "snp_1" },
      ]).success,
    ).toBe(false);
    expect(parse([{ ...valid, id: "" }]).success).toBe(false);
    expect(parse([{ ...valid, id: "<script>" }]).success).toBe(false);
    expect(parse([{ ...valid, id: "x".repeat(65) }]).success).toBe(false);
  });

  it("rejects unknown fields, including the old head and body code", () => {
    expect(parse([{ ...valid, extra: true }]).success).toBe(false);
    expect(
      updateSchoolCodeInjectionBodySchema.safeParse({
        codeSnippets: [],
        codeInjectionHead: "<script></script>",
      }).success,
    ).toBe(false);
    expect(updateSchoolCodeInjectionBodySchema.safeParse({}).success).toBe(false);
  });

  it("stays a high-impact operation that MCP asks to confirm", () => {
    expect(MCP_HIGH_IMPACT_OPERATIONS.has("updateSchoolCodeInjection")).toBe(true);
  });
});

describe("normalizeCodeSnippets", () => {
  const ids = () => {
    let n = 0;
    return () => {
      n += 1;
      return `snp_new${n}`;
    };
  };

  it("keeps the order and given ids, assigns missing ones and trims names", () => {
    expect(
      normalizeCodeSnippets(
        [
          { ...valid, name: "  GA  " },
          { ...valid, id: "snp_kept", location: "body", category: "necessary" },
        ],
        ids(),
      ),
    ).toEqual([
      { ...valid, id: "snp_new1", name: "GA" },
      {
        ...valid,
        id: "snp_kept",
        location: "body",
        category: "necessary",
      },
    ]);
  });

  it("gives a repeated id a new one, keeping the first", () => {
    const result = normalizeCodeSnippets(
      [
        { ...valid, id: "snp_a" },
        { ...valid, id: "snp_a", name: "Copy" },
      ],
      ids(),
    );
    expect(result.map((s) => s.id)).toEqual(["snp_a", "snp_new1"]);
  });

  it("never hands out an id already in the list", () => {
    const result = normalizeCodeSnippets([{ ...valid, id: "snp_new1" }, valid], ids());
    expect(result.map((s) => s.id)).toEqual(["snp_new1", "snp_new2"]);
  });

  it("drops fields that aren't part of a snippet", () => {
    const [snippet] = normalizeCodeSnippets(
      [{ ...valid, extra: 1 } as unknown as typeof valid],
      ids(),
    );
    expect(Object.keys(snippet!).sort()).toEqual([
      "category",
      "code",
      "id",
      "location",
      "name",
    ]);
  });
});

describe("hasCodeSnippets", () => {
  it("counts only snippets with code", () => {
    expect(hasCodeSnippets([])).toBe(false);
    expect(
      hasCodeSnippets([
        { ...valid, id: "a", code: "  " },
        { ...valid, id: "b" },
      ]),
    ).toBe(true);
    expect(hasCodeSnippets([{ ...valid, id: "a", code: "\n" }])).toBe(false);
  });
});
