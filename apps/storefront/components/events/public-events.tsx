"use client";

import Link from "next/link";
import { useTranslations } from "use-intl";
import {
  EventBadges,
  EventCalendarActions,
  EventDescription,
  EventJoinPanel,
  EventTimes,
  useNow,
} from "@/components/events/event-parts";
import { EventListCard } from "@/components/events/learner-events";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader2,
  LearnerLink,
  LearnerText2,
} from "@/components/themed-page-builder";
import { useSignedInVisitor } from "@/components/use-header-account";
import { eventHref, type LearnerEvent } from "@/lib/events";

/** The school site's events page: upcoming public events, then past ones. */
export function PublicEvents({
  upcoming,
  past,
}: {
  upcoming: LearnerEvent[];
  past: LearnerEvent[];
}) {
  const t = useTranslations("events");
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-8">
      <header className="grid gap-2">
        <LearnerHeader1>{t("title")}</LearnerHeader1>
        <LearnerText2 className="text-muted-foreground">{t("publicSubtitle")}</LearnerText2>
      </header>
      <section className="grid gap-3" aria-label={t("upcoming")}>
        {upcoming.length === 0 ? (
          <LearnerText2 className="text-muted-foreground">{t("publicEmpty")}</LearnerText2>
        ) : (
          upcoming.map((event) => (
            <EventListCard key={event.id} event={event} href={eventHref(event, "public")} />
          ))
        )}
      </section>
      {past.length > 0 ? (
        <section className="grid gap-3" aria-label={t("pastHeading")}>
          <LearnerHeader2>{t("pastHeading")}</LearnerHeader2>
          {past.map((event) => (
            <EventListCard key={event.id} event={event} href={eventHref(event, "public")} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

/** A public event's page. Answering needs a signed-in learner, on the dashboard. */
export function PublicEventDetail({ event }: { event: LearnerEvent }) {
  const t = useTranslations("events");
  const schoolId = useSchoolId();
  const signedIn = useSignedInVisitor();
  const dashboardHref = eventHref(event, "dashboard");
  const now = useNow();
  const open = event.status === "published" && (!now || now < new Date(event.endsAt));
  return (
    <article className="mx-auto grid w-full max-w-3xl gap-6">
      <LearnerLink href="/events" className="w-fit text-sm">
        {t("back")}
      </LearnerLink>
      <header className="grid gap-3">
        <EventBadges event={event} />
        <LearnerHeader1>{event.title}</LearnerHeader1>
        <EventTimes event={event} />
      </header>
      <LearnerCard>
        <LearnerCardContent className="grid gap-5">
          <EventJoinPanel event={event} />
          {open ? (
            <>
              <LearnerButton asChild variant="outline" className="w-fit">
                <Link
                  href={
                    signedIn
                      ? dashboardHref
                      : `/login?next=${encodeURIComponent(dashboardHref)}`
                  }
                >
                  {signedIn ? t("rsvpQuestion") : t("signInToRsvp")}
                </Link>
              </LearnerButton>
              <EventCalendarActions
                event={event}
                calendarPath={publicApiPath(
                  schoolId,
                  `/events/${encodeURIComponent(event.id)}/calendar`,
                )}
              />
            </>
          ) : null}
        </LearnerCardContent>
      </LearnerCard>
      <EventDescription value={event.description} />
    </article>
  );
}
