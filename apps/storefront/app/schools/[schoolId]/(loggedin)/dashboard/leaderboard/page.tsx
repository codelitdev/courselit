import { LearnerLeaderboardPage } from "@/components/communities/learner-gamification";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The community's leaderboard, the member's streak and challenges; the
// dashboard layout adds the shell.

export const generateMetadata = learnerPageMetadata((t) => t("layout.navLeaderboard"));

export default function LearnerLeaderboardRoute() {
  return <LearnerLeaderboardPage />;
}
