"use client";

import type { ContactFilterTagOption } from "@sendlit/email-blocks";
import { useCallback, useEffect, useRef, useState } from "react";
import { contactTagsApi } from "./contact-tags";
import { hasSchoolPermission, type SchoolWithPermissions } from "./school-permissions";

/**
 * The school's contact tags for the contact filter's searchable tag list.
 * `tagOptions` is undefined when they can't be loaded, or the viewer may not
 * see them, so the filter falls back to typing a tag.
 */
export function useContactTagOptions(
  school: (SchoolWithPermissions & { id: string }) | null,
): { tagOptions?: ContactFilterTagOption[]; reloadTags: () => void } {
  const [tagOptions, setTagOptions] = useState<ContactFilterTagOption[] | undefined>(
    [],
  );
  const latestRequest = useRef(0);
  const allowed = hasSchoolPermission(school, "contacts:read");
  const schoolId = allowed ? school?.id : undefined;

  const reloadTags = useCallback(() => {
    if (!schoolId) return;
    const request = ++latestRequest.current;
    contactTagsApi(schoolId)
      .listTags()
      .then((loaded) => {
        if (request === latestRequest.current) setTagOptions(loaded);
      })
      .catch(() => {
        // Keep a list that already loaded; it's only a little out of date.
        if (request === latestRequest.current) {
          setTagOptions((current) => (current?.length ? current : undefined));
        }
      });
  }, [schoolId]);

  useEffect(reloadTags, [reloadTags]);

  return { tagOptions: school && !allowed ? undefined : tagOptions, reloadTags };
}
