// Decides how much of the code quality workflow a pull request needs, from the
// files it changes:
//
//   docs        only documentation and website content: fast tests only
//   release     a version bump: only `"version"` lines in package.json files and
//               bun.lock, the release-please manifest, and docs: fast tests only
//   no-api      code the API doesn't depend on: everything but the API suite
//   full        anything else
//
// Usage: bun scripts/ci-scope.mjs <base> <head>
//
// Both lists name what is safe to skip for, so a new or unlisted path gets a
// full run.

const DOCS = [/^docs\//, /^frontlit\//, /^assets\//, /^[^/]+\.md$/];

// Keep in step with the workspace dependencies of apps/api; a test checks it.
export const API_INDEPENDENT_WORKSPACES = [
  "apps/admin",
  "apps/storefront",
  "packages/page-blocks",
  "packages/components-library",
  "packages/cli",
];

// The files a version bump touches, and the only lines it may change in each.
// Matching lines, not files, keeps a dependency change in package.json or
// bun.lock out of the release scope.
const VERSION_LINE = /^\s*"version": "[^"]*",?$/;
const VERSION_FILES = [
  [/^(?:(?:apps|packages)\/[^/]+\/)?package\.json$/, VERSION_LINE],
  [/^bun\.lock$/, VERSION_LINE],
  [/^\.release-please-manifest\.json$/, /^\s*"\.": "[^"]*",?$/],
];

const isDocs = (file) => DOCS.some((pattern) => pattern.test(file));
const versionLineOf = (file) =>
  VERSION_FILES.find(([pattern]) => pattern.test(file))?.[1];

/** The added and removed lines of a `git diff -U0` of one file. */
export function changedLines(diff) {
  return diff
    .split("\n")
    .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line))
    .map((line) => line.slice(1));
}

function isVersionBump(file, diffOf) {
  const versionLine = versionLineOf(file);
  if (!versionLine) return false;
  const lines = changedLines(diffOf(file));
  return lines.length > 0 && lines.every((line) => versionLine.test(line));
}

const isApiIndependent = (file) =>
  isDocs(file) || API_INDEPENDENT_WORKSPACES.some((dir) => file.startsWith(`${dir}/`));

/**
 * @param files the changed paths
 * @param diffOf returns the `git diff -U0` of one changed file
 */
export function ciScope(files, diffOf = () => "") {
  if (files.length === 0) return "full";
  if (files.every(isDocs)) return "docs";
  if (files.every((file) => isDocs(file) || isVersionBump(file, diffOf))) {
    return "release";
  }
  if (files.every(isApiIndependent)) return "no-api";
  return "full";
}

if (import.meta.main) {
  const [base, head] = Bun.argv.slice(2);
  if (!base || !head) throw new Error("Usage: bun scripts/ci-scope.mjs <base> <head>");
  const git = (...args) => {
    const result = Bun.spawnSync(["git", ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString();
  };
  const files = git("diff", "--name-only", "--no-renames", "-z", base, head)
    .split("\0")
    .filter(Boolean);
  const diffOf = (file) => git("diff", "-U0", "--no-renames", base, head, "--", file);
  console.log(ciScope(files, diffOf));
}
