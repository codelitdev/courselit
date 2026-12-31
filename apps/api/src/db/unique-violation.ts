/**
 * Whether a database error (or one it wraps, as Drizzle's "Failed query"
 * errors do) is a Postgres unique violation. Pass `constraint` to match one
 * index or constraint only, or a group of them by pattern. The text of the error
 * never names the constraint, so don't look for it there.
 */
export function isUniqueViolation(error: unknown, constraint?: string | RegExp): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (candidate.code === "23505") {
      if (constraint === undefined) return true;
      return typeof constraint === "string"
        ? candidate.constraint === constraint
        : constraint.test(String(candidate.constraint));
    }
    current = candidate.cause;
  }
  return false;
}
