"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  EventBadges,
  EventCalendarActions,
  EventDescription,
  EventJoinPanel,
  EventRsvpButtons,
  EventTimes,
} from "@/components/events/event-parts";
import {
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerLink,
  LearnerText2,
} from "@/components/themed-page-builder";
import type { LearnerEvent } from "@/lib/events";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";

/** One event for a signed-in learner: when, joining, RSVP and calendar. */
export function LearnerEventDetail({ eventId }: { eventId: string }) {
  const t = useTranslations("events");
  const errorText = useLearnerErrorMessage();
  const [event, setEvent] = useState<LearnerEvent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/v1/learner/events/${encodeURIComponent(eventId)}`;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void requestJson<LearnerEvent>(path)
      .then((body) => {
        if (active) setEvent(body);
      })
      .catch((caught) => {
        if (active) setError(errorText(caught, t("notFound")));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [path, t]);

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6">
      <LearnerLink href="/dashboard/events" className="w-fit text-sm">
        {t("back")}
      </LearnerLink>
      {loading ? (
        <CourseLitLoading label={t("loading")} className="min-h-64" />
      ) : !event ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error ?? t("notFound")}
        </LearnerText2>
      ) : (
        <article className="grid gap-6">
          <header className="grid gap-3">
            <EventBadges event={event} />
            <LearnerHeader1>{event.title}</LearnerHeader1>
            <EventTimes event={event} />
          </header>
          <LearnerCard>
            <LearnerCardContent className="grid gap-5">
              <EventJoinPanel event={event} />
              <EventRsvpButtons event={event} onChange={setEvent} />
              {event.status === "published" ? (
                <EventCalendarActions event={event} calendarPath={`${path}/calendar`} />
              ) : null}
            </LearnerCardContent>
          </LearnerCard>
          <EventDescription value={event.description} />
        </article>
      )}
    </div>
  );
}
