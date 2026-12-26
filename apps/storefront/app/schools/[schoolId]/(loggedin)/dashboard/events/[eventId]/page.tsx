import { LearnerEventDetail } from "@/components/events/learner-event-detail";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

export const generateMetadata = learnerPageMetadata((t) => t("dashboard.layout.events"));

export default async function LearnerEventPage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  return <LearnerEventDetail eventId={eventId} />;
}
