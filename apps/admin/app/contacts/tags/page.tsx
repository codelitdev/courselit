"use client";

import { TagManager } from "@sendlit/email-blocks";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitInlineLoading, CourseLitLoading } from "@/components/loading";
import { RestrictedPage } from "@/components/permission-message";
import { contactTagsApi, tagSequenceHref } from "@/lib/contact-tags";
import { hasSchoolPermission } from "@/lib/school-permissions";

type School = { id: string; permissions?: readonly string[]; selected?: boolean };

/** Every tag on the school's contacts: counts, rename and delete, from SendLit. */
export default function ContactTagsPage() {
  const [school, setSchool] = useState<School | null>(null);
  const schoolId = school?.id ?? null;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: School[] }) => {
        const selected = body.items?.find((item) => item.selected) ?? body.items?.[0];
        if (selected) setSchool(selected);
        else setError("Unable to load school context.");
      })
      .catch(() => setError("Unable to load school context."));
  }, []);

  const api = useMemo(() => (schoolId ? contactTagsApi(schoolId) : null), [schoolId]);

  if (school && !hasSchoolPermission(school, "contacts:read")) {
    return <RestrictedPage title="Tags" permission="contacts:read" />;
  }

  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader
          title="Tags"
          description="Every tag your contacts carry. Rename a tag to fix it everywhere it's used, or delete one you no longer need."
        />
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : api ? (
          <TagManager
            {...api}
            sequenceHref={tagSequenceHref}
            linkComponent={Link}
            loadingIndicator={
              // Also shown in the delete dialog while it looks up the tag's uses.
              <CourseLitInlineLoading label="Loading…" className="py-12" />
            }
          />
        ) : (
          <CourseLitLoading label="Loading tags…" className="py-12" />
        )}
        <DocsResources area="tags" />
      </main>
    </AuthGate>
  );
}
