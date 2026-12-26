import { LearnerProducts } from "@/components/dashboard/learner-products";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// Enrolled products are a protected learner surface.

export const generateMetadata = learnerPageMetadata((t) => t("dashboard.layout.products"));

export default function LearnerProductsPage() {
  return <LearnerProducts />;
}
