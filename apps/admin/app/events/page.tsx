"use client";

import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { EventList } from "@/components/events/event-list";
import { useEventsSchool } from "@/components/events/use-events-school";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";

export default function EventsPage() {
  useSetBreadcrumb([{ label: "Events" }]);
  const { school, error, canRead, canWrite } = useEventsSchool();

  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader
          title="Events"
          description="Live sessions on your own meeting link: webinars, cohort calls and workshops. Learners RSVP, add them to their calendar and get reminders."
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : !school ? (
          <CourseLitLoading label="Loading…" className="py-12" />
        ) : !canRead ? (
          <p role="alert" className="text-sm text-destructive">
            You don&apos;t have permission to see events.
          </p>
        ) : (
          <EventList schoolId={school.id} canWrite={canWrite} />
        )}
        <DocsResources area="events" />
      </main>
    </AuthGate>
  );
}
