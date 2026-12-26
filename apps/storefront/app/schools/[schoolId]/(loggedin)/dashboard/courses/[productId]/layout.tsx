import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getPublicProductDetail } from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";

// The page is a client component, so its title is set here.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string; productId: string }>;
}): Promise<Metadata> {
  const { schoolId, productId } = await params;
  const [product, { t }] = await Promise.all([
    getPublicProductDetail(schoolId, decodeURIComponent(productId)),
    getStorefrontTranslator(schoolId),
  ]);
  return { title: product?.title?.trim() || t("dashboard.layout.products") };
}

export default function LearnerCourseLayout({ children }: { children: ReactNode }) {
  return children;
}
