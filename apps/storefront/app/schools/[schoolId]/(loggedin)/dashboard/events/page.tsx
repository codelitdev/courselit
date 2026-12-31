import { LearnerEvents } from "@/components/events/learner-events";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// The learner's calendar: the events of their courses, community and school.

export const generateMetadata = learnerPageMetadata((t) => t("dashboard.layout.events"));

export default function LearnerEventsPage() {
  return <LearnerEvents />;
}
