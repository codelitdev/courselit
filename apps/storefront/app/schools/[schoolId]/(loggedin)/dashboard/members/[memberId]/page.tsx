import { LearnerMemberProfile } from "@/components/communities/learner-member-profile";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

export const generateMetadata = learnerPageMetadata((t) => t("layout.navMembers"));

export default async function LearnerMemberProfilePage({
  params,
}: {
  params: Promise<{ memberId: string }>;
}) {
  const { memberId } = await params;
  return <LearnerMemberProfile memberId={memberId} />;
}
