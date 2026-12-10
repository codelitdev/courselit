"use client";

import { useEffect, useState } from "react";
import { hasAnySchoolPermission, hasSchoolPermission } from "@/lib/school-permissions";

export type EventsSchool = {
  id: string;
  name?: string;
  permissions?: readonly string[];
  selected?: boolean;
  /** The school's IANA time zone; new events start in it. */
  timeZone?: string | null;
};

/**
 * The selected school and what its member may do with events: see them with
 * products or community read access, manage those of the audiences they can
 * write (the API checks each event's audience).
 */
export function useEventsSchool() {
  const [school, setSchool] = useState<EventsSchool | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: EventsSchool[] }) => {
        const selected =
          body.items?.find((item) => item.selected) ?? body.items?.[0] ?? null;
        if (!selected) setError("Unable to load school context.");
        setSchool(selected);
      })
      .catch(() => setError("Unable to load school context."));
  }, []);

  return {
    school,
    error,
    canRead: hasAnySchoolPermission(school, ["products:read", "communities:read"]),
    canWrite: hasAnySchoolPermission(school, ["products:write", "communities:write"]),
    canWriteProducts: hasSchoolPermission(school, "products:write"),
    canWriteCommunity: hasSchoolPermission(school, "communities:write"),
  };
}
