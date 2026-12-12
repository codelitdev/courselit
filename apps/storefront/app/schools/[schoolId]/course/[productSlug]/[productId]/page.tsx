import type { Metadata } from "next";
import { courseViewerTitle } from "@/lib/course-viewer-title";
import { getPublicProductDetail } from "@/lib/courselit-public";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string; productId: string }>;
}): Promise<Metadata> {
  const { schoolId, productId } = await params;
  const product = await getPublicProductDetail(schoolId, decodeURIComponent(productId));
  const title = courseViewerTitle(product);
  return title ? { title } : {};
}

// The course viewer is rendered by the layout, so it survives lesson changes.
export default function CoursePage() {
  return null;
}
