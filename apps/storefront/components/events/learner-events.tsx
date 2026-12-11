"use client";

import { CalendarDays } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  EventBadges,
  EventRsvpLabel,
  EventTimes,
  useViewerTimeZone,
} from "@/components/events/event-parts";
import {
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader2,
  LearnerHeader3,
  LearnerText2,
} from "@/components/themed-page-builder";
import { eventHref, groupEventsByDay, type LearnerEvent } from "@/lib/events";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";

type When = "upcoming" | "past";
type EventPage = { items: LearnerEvent[]; nextCursor: string | null };

function eventsPath(when: When, cursor: string | null) {
  const query = new URLSearchParams({ when });
  if (cursor) query.set("cursor", cursor);
  return `/api/v1/learner/events?${query.toString()}`;
}

/** One event in a list, linking to its page. */
export function EventListCard({
  event,
  href,
}: {
  event: LearnerEvent;
  href: string;
}) {
  return (
    <LearnerCard isLink className="transition-colors hover:border-primary/60">
      <Link href={href} className="block">
        <LearnerCardContent className="grid gap-2">
          <LearnerHeader3 className="m-0!">{event.title}</LearnerHeader3>
          <EventTimes event={event} compact />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <EventBadges event={event} />
            <EventRsvpLabel rsvp={event.rsvp} />
          </div>
        </LearnerCardContent>
      </Link>
    </LearnerCard>
  );
}

/** The learner's calendar: upcoming events by day, and past ones. */
export function LearnerEvents() {
  const t = useTranslations("events");
  const locale = useLocale();
  const errorText = useLearnerErrorMessage();
  const viewerZone = useViewerTimeZone();
  const [when, setWhen] = useState<When>("upcoming");
  const [events, setEvents] = useState<LearnerEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void requestJson<EventPage>(eventsPath(when, null))
      .then((body) => {
        if (!active) return;
        setEvents(body.items);
        setNextCursor(body.nextCursor);
      })
      .catch((caught) => {
        if (active) setError(errorText(caught, t("loadError")));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [when, t]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const body = await requestJson<EventPage>(eventsPath(when, nextCursor));
      setEvents((current) => [...current, ...body.items]);
      setNextCursor(body.nextCursor);
    } catch (caught) {
      setError(errorText(caught, t("loadError")));
    } finally {
      setLoadingMore(false);
    }
  }

  const groups = groupEventsByDay(events, locale, viewerZone ?? undefined);

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-7">
      <header>
        <LearnerText2 className="text-muted-foreground">{t("eyebrow")}</LearnerText2>
        <LearnerHeader1>{t("title")}</LearnerHeader1>
        <LearnerText2 className="mt-2 text-muted-foreground">{t("subtitle")}</LearnerText2>
      </header>
      <div className="flex gap-2" role="group" aria-label={t("listLabel")}>
        {(["upcoming", "past"] as const).map((option) => (
          <LearnerButton
            key={option}
            type="button"
            size="sm"
            variant={when === option ? "default" : "outline"}
            aria-pressed={when === option}
            onClick={() => setWhen(option)}
          >
            {option === "upcoming" ? t("upcoming") : t("past")}
          </LearnerButton>
        ))}
      </div>
      {error ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error}
        </LearnerText2>
      ) : null}
      {loading ? (
        <CourseLitLoading label={t("loading")} className="min-h-64" />
      ) : events.length === 0 ? (
        <LearnerCard>
          <LearnerCardContent className="grid justify-items-start gap-3">
            <CalendarDays aria-hidden className="size-8 text-muted-foreground" />
            <LearnerHeader2>
              {when === "upcoming" ? t("emptyUpcoming") : t("emptyPast")}
            </LearnerHeader2>
            {when === "upcoming" ? (
              <LearnerText2 className="text-muted-foreground">
                {t("emptyUpcomingBody")}
              </LearnerText2>
            ) : null}
          </LearnerCardContent>
        </LearnerCard>
      ) : (
        <section className="grid gap-6" aria-label={t("listLabel")}>
          {groups.map((group) => (
            <div key={group.key} className="grid gap-3">
              <LearnerText2 className="font-medium text-muted-foreground">
                {group.label}
              </LearnerText2>
              {group.events.map((event) => (
                <EventListCard
                  key={event.id}
                  event={event}
                  href={eventHref(event, "dashboard")}
                />
              ))}
            </div>
          ))}
          {nextCursor ? (
            <LearnerButton
              type="button"
              variant="outline"
              className="justify-self-center"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {t("loadMore")}
            </LearnerButton>
          ) : null}
        </section>
      )}
    </div>
  );
}
