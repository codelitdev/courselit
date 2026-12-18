// Decides how much of the code quality workflow a pull request needs, from the
// files it changes:
//
//   docs        only documentation and website content: fast tests only
//   no-api      code the API doesn't depend on: everything but the API suite
//   full        anything else
//
// Usage: git diff --name-only --no-renames -z <base> <head> | bun scripts/ci-scope.mjs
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

const isDocs = (file) => DOCS.some((pattern) => pattern.test(file));
const isApiIndependent = (file) =>
  isDocs(file) || API_INDEPENDENT_WORKSPACES.some((dir) => file.startsWith(`${dir}/`));

export function ciScope(files) {
  if (files.length === 0) return "full";
  if (files.every(isDocs)) return "docs";
  if (files.every(isApiIndependent)) return "no-api";
  return "full";
}

if (import.meta.main) {
  const files = (await Bun.stdin.text()).split("\0").filter(Boolean);
  console.log(ciScope(files));
}
