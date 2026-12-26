/** Apostrophes join a word ("Lena's" is "lenas", not "lena-s"). */
const APOSTROPHES = /['’ʼ]/g;

/** Letters that Unicode doesn't split into a base letter and an accent. */
const LETTERS: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

/**
 * The address made from a title or name: "Über uns" is "uber-uns". The API
 * saves it and the admin previews it. Empty when no Latin letter or digit is
 * left, as for a title in another script, so callers bring a fallback. An
 * address it made comes back unchanged.
 */
export function slugify(value: string, maxLength = 200): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[ßæœøłđðþı]/g, (letter) => LETTERS[letter]!)
    .replace(APOSTROPHES, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}
