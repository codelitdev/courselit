import { LearnerFeed } from "@/components/dashboard/learner-feed";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The dashboard root is the aggregate feed for all accessible spaces.

export const generateMetadata = learnerPageMetadata((t) => t("layout.navHome"));

export default function LearnerDashboardPage() {
  return <LearnerFeed />;
}
