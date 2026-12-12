/**
 * The product documentation, published from `frontlit/docs`. Pages keep the
 * folder and file name of their source: `settings/payments.md` is
 * `docs/settings/payments`.
 */
export const DOCS_BASE_URL = "https://courselit.app/docs";

export function docsUrl(path = ""): string {
  const clean = path.replace(/^\/+|\/+$/g, "");
  return clean ? `${DOCS_BASE_URL}/${clean}` : DOCS_BASE_URL;
}
