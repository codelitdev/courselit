import { LearnerSpacePost } from "@/components/communities/learner-community";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

export const generateMetadata = learnerPageMetadata((t) => t("dashboard.layout.feed"));

export default async function LearnerSpacePostPage({
  params,
}: {
  params: Promise<{ spaceId: string; postId: string }>;
}) {
  const { spaceId, postId } = await params;
  return <LearnerSpacePost spaceId={spaceId} postId={postId} />;
}
