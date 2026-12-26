import { LearnerMemberDirectory } from "@/components/communities/learner-member-directory";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The community's member directory; the dashboard layout adds the shell.

export const generateMetadata = learnerPageMetadata((t) => t("layout.navMembers"));

export default function LearnerMembersPage() {
  return <LearnerMemberDirectory />;
}
