import { EventPage } from "@/components/events/event-page";

export default async function EventRoute({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  return <EventPage eventId={eventId} />;
}
