"use client";

import { Badge } from "@codelitdev/design-system";
import type { ContactConsentRecord } from "@courselit/api-contract";
import { ChevronDown, History, MailCheck, MailX, ShieldOff } from "lucide-react";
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

const ACTIONS: Record<
  ContactConsentRecord["action"],
  {
    label: string;
    variant: "success" | "destructive" | "warning";
    icon: typeof MailCheck;
  }
> = {
  opt_in: { label: "Opted in", variant: "success", icon: MailCheck },
  opt_out: { label: "Opted out", variant: "destructive", icon: MailX },
  suppressed: { label: "Stopped", variant: "warning", icon: ShieldOff },
};

/** Where in CourseLit a change happened, by the source CourseLit sends. */
const SOURCES: Record<string, string> = {
  newsletter_signup: "Newsletter signup",
  lead_magnet: "Free download or course",
  learner_profile: "Learner's profile",
  admin_contact_created: "Added by an admin",
  admin_contact_edit: "Changed by an admin",
};

/** How a change reached the mailing service, when CourseLit didn't make it. */
const CHANNELS: Record<string, string> = {
  form: "Signup form",
  unsubscribe_link: "Unsubscribe link in an email",
  list_unsubscribe: "One-click unsubscribe in their mail app",
  suppression: "Bounce or spam complaint",
  pre_tracking: "Recorded before consent tracking",
  import: "Import",
};

function whereLabel(record: ContactConsentRecord): string {
  if (record.source && SOURCES[record.source]) return SOURCES[record.source]!;
  if (CHANNELS[record.channel]) return CHANNELS[record.channel]!;
  return record.source ?? "Marketing settings";
}

function whoLabel(record: ContactConsentRecord): string {
  if (record.actor === "contact") return "The contact";
  if (record.actor === "system") return "The mailing service";
  if (record.adminName) return record.adminName;
  return record.adminId ? "An admin" : "CourseLit";
}

const when = (iso: string) => new Date(iso).toLocaleString();

function ConsentRecordItem({ record }: { record: ContactConsentRecord }) {
  const action = ACTIONS[record.action];
  const preTracking = record.channel === "pre_tracking";
  const Icon = preTracking ? History : action.icon;
  const details: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: "Made by", value: whoLabel(record) },
  ];
  if (record.consentedAt) {
    details.push({ label: "Agreed", value: when(record.consentedAt) });
  }
  details.push({ label: "Recorded", value: when(record.recordedAt) });
  if (record.doubleOptIn !== null) {
    details.push({
      label: "Double opt-in",
      value: record.doubleOptIn ? "Confirmed by email" : "No",
    });
  }
  if (record.ipAddress) {
    details.push({ label: "IP address", value: record.ipAddress, mono: true });
  }
  if (record.userAgent) details.push({ label: "Browser", value: record.userAgent });

  return (
    <li className="rounded-[var(--radius)] border p-3 text-sm">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full flex-wrap items-center gap-2 text-left">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Badge variant={preTracking ? "neutral" : action.variant}>
            {action.label}
          </Badge>
          <span className="font-medium">{whereLabel(record)}</span>
          <span className="text-xs text-muted-foreground">
            {when(record.consentedAt ?? record.recordedAt)}
          </span>
          <ChevronDown
            className="ml-auto size-4 transition-transform group-data-[state=closed]:-rotate-90"
            aria-hidden
          />
        </CollapsibleTrigger>
        {record.wording ? (
          <blockquote className="mt-2 border-l-2 pl-3 text-muted-foreground">
            “{record.wording}”
          </blockquote>
        ) : null}
        {preTracking ? (
          <p className="mt-2 text-xs text-muted-foreground">
            This contact was already{" "}
            {record.action === "opt_in" ? "subscribed" : "unsubscribed"} when consent
            records started. How and when they opted in wasn't recorded.
          </p>
        ) : null}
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
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/**
 * The contact's marketing email consent history, newest first: proof of how
 * and when they opted in or out. Loads on its own so a failure here doesn't
 * block the rest of the contact page.
 */
export function ContactConsentHistory({
  schoolId,
  contactId,
  refreshKey,
}: {
  schoolId: string;
  contactId: string;
  /** Changes after the page saves a subscription change, to reload. */
  refreshKey?: unknown;
}) {
  const [records, setRecords] = useState<ContactConsentRecord[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(
        `/api/v1/contacts/${encodeURIComponent(contactId)}/consent`,
        {
          cache: "no-store",
          credentials: "include",
          headers: { "x-school-id": schoolId },
        },
      );
      if (!response.ok) throw new Error("consent_unavailable");
      const body = (await response.json()) as { items: ContactConsentRecord[] };
      setRecords(body.items);
    } catch {
      setFailed(true);
    }
  }, [schoolId, contactId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey reloads on purpose
  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Consent history</CardTitle>
        <CardDescription>
          When and how this contact opted in or out of marketing email, and the wording
          they agreed to.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? (
          <div className="flex items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground">Couldn't load the consent history.</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void load()}
            >
              Retry
            </Button>
          </div>
        ) : !records ? (
          <CourseLitInlineLoading label="Loading consent history…" className="p-6" />
        ) : records.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No consent records. This contact hasn't opted in to marketing email.
          </p>
        ) : (
          <ul className="space-y-2">
            {records.map((record) => (
              <ConsentRecordItem key={record.id} record={record} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
