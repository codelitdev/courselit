import { describe, expect, it } from "bun:test";
import type { PageData } from "@frontlit/page-builder/models";
import { salesProductToCheck, withAccessPending, withLearnerProduct } from "./sales-visitor";

const product = {
  id: "prd_1",
  slug: "course",
  enrolled: false,
  sections: [{ id: "sec_1", title: "Week 1" }],
  lessons: [{ id: "lsn_1", title: "One", sectionId: "sec_1", requiresEnrollment: true }],
};
const productPage = {
  pageType: "site",
  schoolId: "sch_1",
  courseLitSalesData: { resourceType: "product", product },
} as unknown as PageData;
const communityPage = {
  pageType: "site",
  courseLitSalesData: { resourceType: "community", community: { id: "com_1" } },
} as unknown as PageData;

describe("salesProductToCheck", () => {
  it("names the product of a product sales page", () => {
    expect(salesProductToCheck(productPage)).toBe("prd_1");
  });

  it("skips pages that are not product sales pages", () => {
    expect(salesProductToCheck(communityPage)).toBeNull();
    expect(salesProductToCheck({ pageType: "site" } as PageData)).toBeNull();
  });

  it("skips a product the page already shows as owned", () => {
    const owned = withLearnerProduct(productPage, { enrolled: true });
    expect(salesProductToCheck(owned)).toBeNull();
  });
});

describe("withLearnerProduct", () => {
  it("marks the product as owned with the learner's curriculum", () => {
    const lessons = [{ ...product.lessons[0], availableAt: "2026-12-14T00:00:00.000Z" }];
    const result = withLearnerProduct(productPage, { enrolled: true, lessons });
    const data = result.courseLitSalesData as { product: Record<string, unknown> };
    expect(data.product.enrolled).toBe(true);
    expect(data.product.lessons).toEqual(lessons);
    // Sections the read left out stay as the page had them.
    expect(data.product.sections).toEqual(product.sections);
    expect(data.product.slug).toBe("course");
    expect(result.schoolId).toBe("sch_1");
  });

  it("leaves the page alone when the learner does not own the product", () => {
    expect(withLearnerProduct(productPage, { enrolled: false })).toBe(productPage);
    expect(withLearnerProduct(productPage, null)).toBe(productPage);
  });

  it("leaves pages without a product alone", () => {
    expect(withLearnerProduct(communityPage, { enrolled: true })).toBe(communityPage);
  });
});

describe("withAccessPending", () => {
  const salesProduct = (page: PageData) =>
    (page.courseLitSalesData as { product: Record<string, unknown> }).product;

  it("holds buying while a signed-in learner's access is looked up (#1208)", () => {
    expect(salesProduct(withAccessPending(productPage)).accessPending).toBe(true);
    expect(salesProduct(productPage).accessPending).toBeUndefined();
  });

  it("leaves other pages and owned products alone", () => {
    expect(withAccessPending(communityPage)).toBe(communityPage);
    const owned = withLearnerProduct(productPage, { enrolled: true });
    expect(withAccessPending(owned)).toBe(owned);
  });
});
