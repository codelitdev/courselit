import { describe, expect, it } from "bun:test";
import { catalogProducts } from "./catalog-products";

const course = {
  id: "prd_1",
  slug: "course",
  title: "Course",
  description: "About it",
  kind: "course" as const,
  featuredImage: null,
  currency: "USD",
  priceMinor: 2500,
};

describe("catalogProducts", () => {
  it("keeps the listed products, in order", () => {
    const download = { ...course, id: "prd_2", kind: "download" as const, priceMinor: null };
    expect(catalogProducts([course, download])).toEqual([
      course,
      { ...download, title: "Course" },
    ]);
  });

  it("keeps a product that is not on sale marked as such", () => {
    const [product] = catalogProducts([{ ...course, priceMinor: null, onSale: false }]);
    expect(product?.onSale).toBe(false);
    expect(catalogProducts([{ ...course, onSale: true }])[0]).toEqual(course);
  });

  it("leaves out items without a title or a kind", () => {
    expect(
      catalogProducts([
        { ...course, title: "  " },
        { ...course, kind: undefined },
      ]),
    ).toEqual([]);
  });

  it("fills a missing description and image", () => {
    const [product] = catalogProducts([
      { ...course, description: undefined as unknown as string, featuredImage: undefined as never },
    ]);
    expect(product?.description).toBe("");
    expect(product?.featuredImage).toBeNull();
  });
});
