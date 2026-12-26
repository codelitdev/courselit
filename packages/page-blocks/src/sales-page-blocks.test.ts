import { describe, expect, test } from "bun:test";
import {
  isPageBlockName,
  UNAVAILABLE_PAGE_BLOCKS,
} from "@courselit/api-contract/page-blocks";
import { blockRegistry, getAddableBlocks } from "@frontlit/page-builder";
import {
  COMMUNITY_BLOCK,
  offerSalesPageBlocks,
  PRODUCT_BLOCK,
  PRODUCT_CURRICULUM_BLOCK,
  registerCourseLitBlocks,
} from "./index";

registerCourseLitBlocks();

test("every block the editor knows can be saved through the API", () => {
  const refused = Object.keys(blockRegistry).filter(
    (name) => !isPageBlockName(name) && !UNAVAILABLE_PAGE_BLOCKS.includes(name),
  );
  expect(refused).toEqual([]);
});

const offered = () => getAddableBlocks().map((widget) => widget.metadata.name);

describe("offerSalesPageBlocks", () => {
  test("offers the product blocks only on a product's sales page", () => {
    for (const resourceType of [null, "community"] as const) {
      offerSalesPageBlocks(resourceType);
      // Calling it on every render must not pile up.
      offerSalesPageBlocks(resourceType);
      expect(offered()).not.toContain(PRODUCT_BLOCK);
      expect(offered()).not.toContain(PRODUCT_CURRICULUM_BLOCK);
      expect(offered()).toContain(COMMUNITY_BLOCK);
      offerSalesPageBlocks("product");
      expect(offered()).toContain(PRODUCT_BLOCK);
      expect(offered()).toContain(PRODUCT_CURRICULUM_BLOCK);
    }
  });
});
