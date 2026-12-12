/**
 * The noun that follows a count: "1 contact", "2 contacts". A count that
 * isn't known yet (null) reads as plural ("eligible recipients").
 */
export function countNoun(
  count: number | null | undefined,
  one: string,
  many = `${one}s`,
) {
  return count === 1 ? one : many;
}
