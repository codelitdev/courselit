"use client";

import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { EventEditor } from "@/components/events/event-editor";
import { useEventsSchool } from "@/components/events/use-events-school";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";

export default function NewEventPage() {
  useSetBreadcrumb([{ label: "Events", href: "/events" }, { label: "New event" }]);
  const { school, error, canWrite, canWriteProducts, canWriteCommunity } =
    useEventsSchool();

  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader
          title="New event"
          description="It starts as a draft. Publish it when it's ready for attendees."
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : !school ? (
          <CourseLitLoading label="Loading…" className="py-12" />
        ) : !canWrite ? (
          <p role="alert" className="text-sm text-destructive">
            You don&apos;t have permission to create events.
          </p>
        ) : (
          <EventEditor
            schoolId={school.id}
            schoolTimeZone={school.timeZone}
            event={null}
            canWriteProducts={canWriteProducts}
            canWriteCommunity={canWriteCommunity}
          />
        )}
        <DocsResources area="events" />
      </main>
    </AuthGate>
  );
}
