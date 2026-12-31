import { LearnerFeed } from "@/components/dashboard/learner-feed";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

export const generateMetadata = learnerPageMetadata((t) => t("dashboard.layout.feed"));

export default async function LearnerSpaceFeedPage({
  params,
}: {
  params: Promise<{ spaceId: string }>;
}) {
  const { spaceId } = await params;
  return <LearnerFeed spaceId={spaceId} />;
}
