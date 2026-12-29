/**
 * Names the storefront to the API on reads that fill a shared cache. Such a
 * read has no visitor to count it against, and without this all of them would
 * share the API's limit for one address (apps/api storefront-identity.ts).
 */
export function storefrontHeaders(
  secret = process.env.STOREFRONT_REVALIDATE_SECRET,
): Record<string, string> {
  const value = secret?.trim();
  return value ? { "x-courselit-storefront": value } : {};
}
