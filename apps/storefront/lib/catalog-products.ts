import type { PublicCatalogProduct } from "@/components/public-products-catalog";
import type { listPublicProducts } from "@/lib/courselit-public";

type ListedProduct = Awaited<ReturnType<typeof listPublicProducts>>[number];

/** The catalog's cards from the public product list, in the order listed.
 * Items without a title or kind (never products) are left out. */
export function catalogProducts(items: ListedProduct[]): PublicCatalogProduct[] {
  return items.flatMap((item) =>
    item.title?.trim() && item.kind
      ? [
          {
            id: item.id,
            slug: item.slug,
            kind: item.kind,
            title: item.title,
            description: item.description ?? "",
            featuredImage: item.featuredImage ?? null,
            currency: item.currency,
            priceMinor: item.priceMinor,
            ...(item.onSale === false ? { onSale: false } : {}),
            ...(item.planType
              ? {
                  planType: item.planType,
                  billingInterval: item.billingInterval ?? null,
                  installmentCount: item.installmentCount ?? null,
                }
              : {}),
          },
        ]
      : [],
  );
}
