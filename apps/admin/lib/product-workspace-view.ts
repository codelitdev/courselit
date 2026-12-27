export type ProductWorkspaceView = "overview" | "content" | "manage";

/** The workspace tab for the route segment after `/products/:productId`. */
export function productWorkspaceView(segment: string | null): ProductWorkspaceView {
  return segment === "content" || segment === "manage" ? segment : "overview";
}
