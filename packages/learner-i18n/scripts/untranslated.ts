/**
 * Finds English text written straight into learner-facing JSX, which would
 * show up untranslated: JSX text, and string values of the attributes people
 * read (aria-label, placeholder, title, alt, label). Text from the message
 * catalogues goes through `t(...)` and is never a literal, so anything found
 * here either needs a message or belongs on the allowlist with a reason.
 *
 *   bun scripts/untranslated.ts   # list what the check finds
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Learner-facing source folders, relative to the repository root. */
export const LEARNER_SOURCE_DIRS = [
  "apps/storefront/app",
  "apps/storefront/components",
  "packages/page-blocks/src",
];

const READ_ATTRIBUTES = new Set(["aria-label", "placeholder", "title", "alt", "label"]);

/** Words, not symbols, numbers or class names. */
const HAS_WORDS = /[A-Za-z]{2,}/;

export type UntranslatedText = { file: string; line: number; text: string };

function skipFile(path: string): boolean {
  return (
    !path.endsWith(".tsx") ||
    path.endsWith(".test.tsx") ||
    // Vendored shadcn primitives; the storefront passes them translated labels.
    path.includes("/components/ui/")
  );
}

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listFiles(path);
    return skipFile(path) ? [] : [path];
  });
}

export function findInSource(file: string, source: string): UntranslatedText[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: UntranslatedText[] = [];
  const add = (node: ts.Node, raw: string) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!HAS_WORDS.test(text)) return;
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    found.push({ file, line: line + 1, text });
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      add(node, node.text);
    } else if (ts.isJsxAttribute(node) && READ_ATTRIBUTES.has(node.name.getText())) {
      const value = node.initializer;
      if (value && ts.isStringLiteral(value)) add(value, value.text);
      if (
        value &&
        ts.isJsxExpression(value) &&
        value.expression &&
        (ts.isStringLiteral(value.expression) ||
          ts.isNoSubstitutionTemplateLiteral(value.expression))
      ) {
        add(value.expression, value.expression.text);
      }
    } else if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
      (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))
    ) {
      add(node.expression, node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Every literal in the learner-facing folders, with repository-relative paths. */
export function findUntranslated(root = REPO_ROOT): UntranslatedText[] {
  return LEARNER_SOURCE_DIRS.flatMap((dir) =>
    listFiles(join(root, dir)).flatMap((path) =>
      findInSource(relative(root, path), readFileSync(path, "utf8")),
    ),
  );
}

if (import.meta.main) {
  for (const item of findUntranslated()) {
    console.log(`${item.file}:${item.line}  ${JSON.stringify(item.text)}`);
  }
}
