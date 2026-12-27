"use client";

import { PlatformSegmentedFilter } from "@courselit/components-library";
import { CalendarDays, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { StatusBadge } from "@/components/communities/community-shared";
import { EmptyState } from "@/components/empty-state";
import { CourseLitInlineLoading } from "@/components/loading";
import { Button } from "@/components/ui/codelit/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
import { createLatestLoad } from "@/lib/latest-load";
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
  const router = useRouter();
  const [filter, setFilter] = useState<EventListFilter>("upcoming");
  const [events, setEvents] = useState<AdminEvent[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const viewerZone = useMemo(() => browserTimeZone(), []);
  const [loads] = useState(createLatestLoad);

  useEffect(() => {
    const isLatest = loads.start();
    setEvents(null);
    setNextCursor(null);
    setLoadingMore(false);
    setError(null);
    void schoolRequest<{ items?: AdminEvent[]; nextCursor?: string | null }>(
      schoolId,
      `/api/v1/events?${eventListQuery(filter).toString()}`,
    ).then((result) => {
      if (!isLatest()) return;
      if (!result.ok) {
        setError(eventErrorMessage(result, "Unable to load events."));
        setEvents([]);
        return;
      }
      setEvents(result.body?.items ?? []);
      setNextCursor(result.body?.nextCursor ?? null);
    });
  }, [filter, loads, schoolId]);

  async function loadMore() {
    if (!nextCursor) return;
    const isLatest = loads.join();
    setLoadingMore(true);
    const query = eventListQuery(filter);
    query.set("cursor", nextCursor);
    const result = await schoolRequest<{ items?: AdminEvent[]; nextCursor?: string | null }>(
      schoolId,
      `/api/v1/events?${query.toString()}`,
    );
    if (!isLatest()) return;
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
        <PlatformSegmentedFilter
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
        <CourseLitInlineLoading label="Loading events…" className="py-12" />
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
        <Table className="min-w-[640px]">
          <TableCaption>Events</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              <TableHead>When</TableHead>
              <TableHead>Who can attend</TableHead>
              <TableHead className="text-right">Going</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event) => {
              const time = eventTimeSummary(event, viewerZone);
              const href = `/events/${encodeURIComponent(event.id)}`;
              return (
                <TableRow
                  key={event.id}
                  className="cursor-pointer"
                  onClick={() => router.push(href)}
                >
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <Link
                        href={href}
                        className="font-medium hover:underline"
                        onClick={(clickEvent) => clickEvent.stopPropagation()}
                      >
                        {event.title}
                      </Link>
                      <EventStatusBadge status={event.status} />
                    </div>
                  </TableCell>
                  <TableCell>
                    <div>{time.local}</div>
                    {time.eventZone ? (
                      <div className="text-xs text-muted-foreground">{time.eventZone}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>{EVENT_AUDIENCE_LABELS[event.audience]}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    {event.rsvpCounts.going}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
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
