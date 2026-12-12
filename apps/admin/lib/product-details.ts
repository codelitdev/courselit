/**
 * The drafts the details form shows after a save. The server cleans the link
 * (`One Pound Dinners!!` is saved as `one-pound-dinners`), so the form shows
 * what was saved, not what was typed.
 */
export function savedDetailsDrafts(saved: { title: string; slug: string }): {
  title: string;
  slug: string;
} {
  return { title: saved.title, slug: saved.slug };
}
