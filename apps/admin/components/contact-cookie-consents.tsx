"use client";

import { Badge } from "@codelitdev/design-system";
import type { ContactCookieConsent } from "@courselit/api-contract";
import { ChevronDown, Cookie } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { CourseLitInlineLoading } from "@/components/loading";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/codelit/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  acceptedCategoriesLabel,
  CATEGORY_LABELS,
  CONSENT_ACTION_LABELS,
} from "@/lib/cookie-consent";

const ACTION_VARIANTS: Record<
  ContactCookieConsent["action"],
  "success" | "destructive" | "neutral"
> = {
  accept_all: "success",
  reject_all: "destructive",
  custom: "neutral",
};

const when = (iso: string) => new Date(iso).toLocaleString();

function DecisionItem({ decision }: { decision: ContactCookieConsent }) {
  const shown = decision.shown;
  const details: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: "Accepted", value: acceptedCategoriesLabel(decision.categories) },
    { label: "Banner revision", value: String(decision.revision) },
    { label: "Consent ID", value: decision.consentId, mono: true },
  ];
  if (decision.anonymizedIp) {
    details.push({ label: "IP address", value: decision.anonymizedIp, mono: true });
  }
  if (decision.userAgent) details.push({ label: "Browser", value: decision.userAgent });

  return (
    <li className="rounded-[var(--radius)] border p-3 text-sm">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full flex-wrap items-center gap-2 text-left">
          <Cookie className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Badge variant={ACTION_VARIANTS[decision.action]}>
            {CONSENT_ACTION_LABELS[decision.action]}
          </Badge>
          <span className="font-medium">
            {acceptedCategoriesLabel(decision.categories)}
          </span>
          <span className="text-xs text-muted-foreground">
            {when(decision.recordedAt)}
          </span>
          <ChevronDown
            className="ml-auto size-4 transition-transform group-data-[state=closed]:-rotate-90"
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <dl className="mt-3 space-y-1.5 text-xs">
            {details.map((detail) => (
              <div key={detail.label} className="grid grid-cols-[7rem_1fr] gap-2">
                <dt className="text-muted-foreground">{detail.label}</dt>
                <dd className={detail.mono ? "break-all font-mono" : "break-words"}>
                  {detail.value}
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 space-y-1.5 border-l-2 pl-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">What the banner showed</p>
            {shown ? (
              <>
                <p>Title: {shown.title ?? "Default title"}</p>
                <p>Description: {shown.description ?? "Default description"}</p>
                <p>Privacy policy link: {shown.policyUrl ?? "None"}</p>
                <p>Language: {shown.locale}</p>
                <ul className="space-y-1">
                  {shown.categories.map((category) => (
                    <li key={category.id}>
                      {CATEGORY_LABELS[category.id]}:{" "}
                      {category.description ?? "Default description"}
                      {category.services ? ` (Services: ${category.services})` : ""}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>The wording of this revision is no longer kept.</p>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/**
 * The contact's cookie banner decisions on the school's website, newest
 * first: proof of what they agreed to and when. Read-only.
 */
export function ContactCookieConsents({
  schoolId,
  contactId,
}: {
  schoolId: string;
  contactId: string;
}) {
  const [decisions, setDecisions] = useState<ContactCookieConsent[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(
        `/api/v1/contacts/${encodeURIComponent(contactId)}/cookie-consents`,
        {
          cache: "no-store",
          credentials: "include",
          headers: { "x-school-id": schoolId },
        },
      );
      if (!response.ok) throw new Error("cookie_consents_unavailable");
      const body = (await response.json()) as { items: ContactCookieConsent[] };
      setDecisions(body.items);
    } catch {
      setFailed(true);
    }
  }, [schoolId, contactId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cookie consent</CardTitle>
        <CardDescription>
          The choices this contact made in your website's cookie banner while signed in,
          or before signing in on the same browser. Kept for 12 months.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? (
          <div className="flex items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground">
              Couldn't load the cookie consent log.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void load()}
            >
              Retry
            </Button>
          </div>
        ) : !decisions ? (
          <CourseLitInlineLoading label="Loading cookie consent…" className="p-6" />
        ) : decisions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No cookie banner choices recorded for this contact.
          </p>
        ) : (
          <ul className="space-y-2">
            {decisions.map((decision) => (
              <DecisionItem key={decision.id} decision={decision} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
