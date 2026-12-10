"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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
import { requestJson } from "@/lib/request-json";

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

/**
 * A public event's page. Answering needs a signed-in learner, on the
 * dashboard. The page is rendered for a visitor, so the join link and the
 * recording (given to signed-in people only) are loaded again in the browser
 * once the visitor turns out to be signed in.
 */
export function PublicEventDetail({ event: initialEvent }: { event: LearnerEvent }) {
  const t = useTranslations("events");
  const schoolId = useSchoolId();
  const signedIn = useSignedInVisitor();
  const [event, setEvent] = useState(initialEvent);
  useEffect(() => setEvent(initialEvent), [initialEvent]);
  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    void requestJson<LearnerEvent>(
      publicApiPath(schoolId, `/events/${encodeURIComponent(initialEvent.id)}`),
    )
      .then((fresh) => {
        if (active) setEvent(fresh);
      })
      .catch(() => {
        // The visitor's view stays; it still says how to get the link.
      });
    return () => {
      active = false;
    };
  }, [signedIn, schoolId, initialEvent.id]);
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
              {/* The join prompt already asks a visitor to sign in. */}
              {signedIn || !event.signInToJoin ? (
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
              ) : null}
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
