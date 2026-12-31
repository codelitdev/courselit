import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { productWorkspaceView } from "./product-workspace-view";

describe("productWorkspaceView", () => {
  test("maps the route segment to its tab", () => {
    expect(productWorkspaceView(null)).toBe("overview");
    expect(productWorkspaceView("content")).toBe("content");
    expect(productWorkspaceView("manage")).toBe("manage");
  });

  test("every tab's page shares the layout that keeps the workspace mounted", () => {
    const workspace = join(import.meta.dir, "../app/products/[productId]/(workspace)");
    for (const file of [
      "layout.tsx",
      "page.tsx",
      "content/page.tsx",
      "manage/page.tsx",
    ]) {
      expect(existsSync(join(workspace, file))).toBe(true);
    }
  });
});
