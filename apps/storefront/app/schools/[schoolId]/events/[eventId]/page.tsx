import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicEventDetail } from "@/components/events/public-events";
import { PublicSitePage } from "@/components/public-site-page";
import { getPublicEvent } from "@/lib/courselit-public";

interface Props {
  params: Promise<{ schoolId: string; eventId: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { schoolId, eventId } = await params;
  const event = await getPublicEvent(schoolId, eventId);
  if (!event) return {};
  return { title: event.title };
}

/** A public event, rendered on the server; times switch to the visitor's zone once loaded. */
export default async function PublicEventPage({ params }: Props) {
  const { schoolId, eventId } = await params;
  const event = await getPublicEvent(schoolId, eventId);
  if (!event) notFound();
  return (
    <PublicSitePage
      pageSlug="events"
      allowEmpty
      systemRoute="events"
      systemContent={<PublicEventDetail event={event} />}
      schoolId={schoolId}
    />
  );
}
