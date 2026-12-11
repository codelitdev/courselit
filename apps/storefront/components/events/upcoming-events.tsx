"use client";

import type { EventAudience } from "@courselit/api-contract/events";
import { CalendarDays } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { EventRsvpLabel, EventTimes } from "@/components/events/event-parts";
import { UpcomingEventChip } from "@/components/events/upcoming-event-chip";
import {
  LearnerBadge,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader4,
  LearnerLink,
  LearnerText1,
} from "@/components/themed-page-builder";
import { eventAudienceFilter, eventHref, type LearnerEvent } from "@/lib/events";
import { requestJson } from "@/lib/request-json";

/**
 * A course's or the community's next few events, linking to their pages.
 * Renders nothing when there are none, or when they can't be loaded.
 */
export function UpcomingEvents({
  productId,
  audience,
  limit = 3,
  variant = "card",
}: {
  productId?: string;
  /** One audience, or several: `["community", "public"]` for a community member. */
  audience?: EventAudience | readonly EventAudience[];
  limit?: number;
  /** `chip`: one line naming the next event, for small screens. */
  variant?: "card" | "chip";
}) {
  const t = useTranslations("events");
  const [events, setEvents] = useState<LearnerEvent[]>([]);
  const audienceFilter = eventAudienceFilter(audience);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ when: "upcoming", limit: String(limit) });
    if (productId) query.set("productId", productId);
    if (audienceFilter) query.set("audience", audienceFilter);
    void requestJson<{ items: LearnerEvent[] }>(`/api/v1/learner/events?${query.toString()}`)
      .then((body) => {
        if (active) setEvents(body.items);
      })
      .catch(() => {
        // The events are extra on this page; it works without them.
      });
    return () => {
      active = false;
    };
  }, [productId, audienceFilter, limit]);

  if (variant === "chip") return <UpcomingEventChip events={events} />;
  if (events.length === 0) return null;
  return (
    <LearnerCard>
      <LearnerCardContent className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <LearnerHeader4 className="m-0! inline-flex items-center gap-2">
            <CalendarDays aria-hidden className="size-5" />
            {t("upcomingHeading")}
          </LearnerHeader4>
          <LearnerLink href="/dashboard/events" className="text-sm">
            {t("viewAll")}
          </LearnerLink>
        </div>
        <ul className="grid gap-3">
          {events.map((event) => (
            <li key={event.id}>
              <Link href={eventHref(event, "dashboard")} className="grid gap-1">
                <LearnerText1 className="m-0! font-medium hover:underline">
                  {event.title}
                </LearnerText1>
                <EventTimes event={event} compact />
                <div className="flex flex-wrap items-center gap-2">
                  {event.status === "cancelled" ? (
                    <LearnerBadge variant="destructive">{t("cancelled")}</LearnerBadge>
                  ) : null}
                  <EventRsvpLabel rsvp={event.rsvp} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </LearnerCardContent>
    </LearnerCard>
  );
}
