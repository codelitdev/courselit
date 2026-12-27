"use client";

import { useParams, useSelectedLayoutSegment } from "next/navigation";
import type { ReactNode } from "react";
import { ProductWorkspace } from "@/components/products/product-workspace";
import { productWorkspaceView } from "@/lib/product-workspace-view";

/**
 * A product's workspace lives in the layout so switching between Overview,
 * Content and Settings keeps it mounted; the pages only select the view.
 */
export default function ProductWorkspaceLayout({ children }: { children: ReactNode }) {
  const { productId } = useParams<{ productId: string }>();
  const view = productWorkspaceView(useSelectedLayoutSegment());
  return (
    <>
      <ProductWorkspace productId={productId} view={view} />
      {children}
    </>
  );
}
