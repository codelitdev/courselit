import { LearnerEventDetail } from "@/components/events/learner-event-detail";

export default async function LearnerEventPage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  return <LearnerEventDetail eventId={eventId} />;
}
