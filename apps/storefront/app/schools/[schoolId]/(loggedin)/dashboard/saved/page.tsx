import { LearnerSavedPosts } from "@/components/communities/learner-saved-posts";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The posts the learner saved to read later; the dashboard layout adds the shell.

export const generateMetadata = learnerPageMetadata((t) => t("layout.navSaved"));

export default function LearnerSavedPostsPage() {
  return <LearnerSavedPosts />;
}
