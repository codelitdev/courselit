import type { PageData } from "@frontlit/page-builder/models";

type LearnerProductView = {
  enrolled?: boolean;
  sections?: unknown[];
  lessons?: unknown[];
};

type SalesProduct = Record<string, unknown> & { id: string; enrolled?: boolean };

function salesProduct(pageData: PageData): SalesProduct | null {
  const data = pageData.courseLitSalesData as
    | { resourceType?: string; product?: SalesProduct }
    | undefined;
  if (data?.resourceType !== "product" || !data.product?.id) return null;
  return data.product;
}

/**
 * The product a sales page sells, when a signed-in learner's own view of it
 * could change the page: public pages are rendered for anonymous visitors,
 * so an owner's "Continue learning" has to be looked up in the browser.
 */
export function salesProductToCheck(pageData: PageData): string | null {
  const product = salesProduct(pageData);
  return product && !product.enrolled ? product.id : null;
}

/**
 * The sales page data while a signed-in learner's access is still being
 * looked up: buying waits, so a learner who already has the product isn't
 * offered Buy now in the meantime (#1208).
 */
export function withAccessPending(pageData: PageData): PageData {
  const product = salesProduct(pageData);
  if (!product || product.enrolled) return pageData;
  return {
    ...pageData,
    courseLitSalesData: {
      ...(pageData.courseLitSalesData as Record<string, unknown>),
      product: { ...product, accessPending: true },
    },
  };
}

/** The sales page data with the learner's own view of the product (their
 * access and drip dates), once the product read says they have it. */
export function withLearnerProduct(
  pageData: PageData,
  learnerView: LearnerProductView | null | undefined,
): PageData {
  const product = salesProduct(pageData);
  if (!product || !learnerView?.enrolled) return pageData;
  return {
    ...pageData,
    courseLitSalesData: {
      ...(pageData.courseLitSalesData as Record<string, unknown>),
      product: {
        ...product,
        enrolled: true,
        ...(Array.isArray(learnerView.sections) ? { sections: learnerView.sections } : {}),
        ...(Array.isArray(learnerView.lessons) ? { lessons: learnerView.lessons } : {}),
      },
    },
  };
}
