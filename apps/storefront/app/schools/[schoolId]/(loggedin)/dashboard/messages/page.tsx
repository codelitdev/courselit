import { LearnerMessages } from "@/components/communities/learner-messages";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The learner's direct conversations; the dashboard layout adds the shell.

export const generateMetadata = learnerPageMetadata((t) => t("layout.navMessages"));

export default function LearnerMessagesPage() {
  return <LearnerMessages />;
}
