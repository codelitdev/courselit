"use client";

import { useEffect, useState } from "react";
import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";
import { type AdminEvent, eventErrorMessage } from "@/lib/events";
import { schoolRequest } from "@/lib/school-api";
import { EventEditor } from "./event-editor";
import { useEventsSchool } from "./use-events-school";

/** One event: its form, actions and RSVPs. */
export function EventPage({ eventId }: { eventId: string }) {
  const { school, error: schoolError, canWriteProducts, canWriteCommunity } =
    useEventsSchool();
  const [event, setEvent] = useState<AdminEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  useSetBreadcrumb([
    { label: "Events", href: "/events" },
    { label: event?.title ?? "Event" },
  ]);

  useEffect(() => {
    if (!school) return;
    let active = true;
    void schoolRequest<AdminEvent>(
      school.id,
      `/api/v1/events/${encodeURIComponent(eventId)}`,
    ).then((result) => {
      if (!active) return;
      if (!result.ok || !result.body) {
        setError(eventErrorMessage(result, "Unable to load this event."));
        return;
      }
      setEvent(result.body);
    });
    return () => {
      active = false;
    };
  }, [eventId, school]);

  const failure = schoolError ?? error;
  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader title={event?.title ?? "Event"} />
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : !school || !event ? (
          <CourseLitLoading label="Loading event…" className="py-12" />
        ) : (
          <EventEditor
            key={event.id}
            schoolId={school.id}
            schoolTimeZone={school.timeZone}
            event={event}
            canWriteProducts={canWriteProducts}
            canWriteCommunity={canWriteCommunity}
          />
        )}
        <DocsResources area="events" />
      </main>
    </AuthGate>
  );
}
