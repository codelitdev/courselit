/** The home page's ID in CourseLit 0.74, which served it at `/p/homepage` too. */
const OLD_HOME_PAGE_ID = "homepage";

type SearchParams = Record<string, string | string[] | undefined>;

/** The slug to look a site page up by, from the end of a `/p/<slug>` address. */
export function sitePageSlugForOldPath(slug: string): string {
  return slug === OLD_HOME_PAGE_ID ? "" : slug;
}

/** A site page's own address, keeping the query (campaign tags, coupons). */
export function sitePagePath(slug: string, searchParams: SearchParams = {}): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(searchParams)) {
    for (const item of [value ?? []].flat()) query.append(name, item);
  }
  const search = query.toString();
  const path = slug.split("/").map(encodeURIComponent).join("/");
  return `/${path}${search ? `?${search}` : ""}`;
}
