"use client";

import { CalendarDays, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { SegmentedFilter, StatusBadge } from "@/components/communities/community-shared";
import { EmptyState } from "@/components/empty-state";
import { CourseLitLoading } from "@/components/loading";
import { Button } from "@/components/ui/codelit/button";
import {
  type AdminEvent,
  browserTimeZone,
  EVENT_AUDIENCE_LABELS,
  EVENT_STATUS_LABELS,
  type EventListFilter,
  eventErrorMessage,
  eventListQuery,
  eventTimeSummary,
} from "@/lib/events";
import { schoolRequest } from "@/lib/school-api";

const STATUS_TONE: Record<AdminEvent["status"], "success" | "muted" | "danger"> = {
  published: "success",
  draft: "muted",
  cancelled: "danger",
};

export function EventStatusBadge({ status }: { status: AdminEvent["status"] }) {
  return <StatusBadge tone={STATUS_TONE[status]}>{EVENT_STATUS_LABELS[status]}</StatusBadge>;
}

export function EventList({ schoolId, canWrite }: { schoolId: string; canWrite: boolean }) {
  const [filter, setFilter] = useState<EventListFilter>("upcoming");
  const [events, setEvents] = useState<AdminEvent[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const viewerZone = useMemo(() => browserTimeZone(), []);

  useEffect(() => {
    let active = true;
    setEvents(null);
    setError(null);
    void schoolRequest<{ items?: AdminEvent[]; nextCursor?: string | null }>(
      schoolId,
      `/api/v1/events?${eventListQuery(filter).toString()}`,
    ).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(eventErrorMessage(result, "Unable to load events."));
        setEvents([]);
        return;
      }
      setEvents(result.body?.items ?? []);
      setNextCursor(result.body?.nextCursor ?? null);
    });
    return () => {
      active = false;
    };
  }, [filter, schoolId]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    const query = eventListQuery(filter);
    query.set("cursor", nextCursor);
    const result = await schoolRequest<{ items?: AdminEvent[]; nextCursor?: string | null }>(
      schoolId,
      `/api/v1/events?${query.toString()}`,
    );
    setLoadingMore(false);
    if (!result.ok) {
      setError(eventErrorMessage(result, "Unable to load more events."));
      return;
    }
    setEvents((current) => [...(current ?? []), ...(result.body?.items ?? [])]);
    setNextCursor(result.body?.nextCursor ?? null);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedFilter
          ariaLabel="Events"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "upcoming", label: "Upcoming" },
            { value: "past", label: "Past" },
            { value: "drafts", label: "Drafts" },
          ]}
        />
        {canWrite ? (
          <Button asChild>
            <Link href="/events/new">
              <Plus className="size-4" />
              New event
            </Link>
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {events === null ? (
        <CourseLitLoading label="Loading events…" className="py-12" />
      ) : events.length === 0 && !error ? (
        <EmptyState
          icon={CalendarDays}
          title={
            filter === "upcoming"
              ? "No upcoming events"
              : filter === "past"
                ? "No past events"
                : "No drafts"
          }
          description="Schedule a webinar, a cohort call or a workshop for anyone, your community or a product's learners."
        />
      ) : events.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-2 pr-4 font-medium">Event</th>
                <th className="py-2 pr-4 font-medium">When</th>
                <th className="py-2 pr-4 font-medium">Who can attend</th>
                <th className="py-2 font-medium">Going</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => {
                const time = eventTimeSummary(event, viewerZone);
                return (
                  <tr key={event.id} className="border-t align-top">
                    <td className="py-3 pr-4">
                      <div className="flex flex-col items-start gap-1">
                        <Link
                          href={`/events/${encodeURIComponent(event.id)}`}
                          className="font-medium hover:underline"
                        >
                          {event.title}
                        </Link>
                        <EventStatusBadge status={event.status} />
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <div>{time.local}</div>
                      {time.eventZone ? (
                        <div className="text-xs text-muted-foreground">{time.eventZone}</div>
                      ) : null}
                    </td>
                    <td className="py-3 pr-4">{EVENT_AUDIENCE_LABELS[event.audience]}</td>
                    <td className="py-3 whitespace-nowrap">{event.rsvpCounts.going}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {nextCursor ? (
        <div className="flex justify-center">
          <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
