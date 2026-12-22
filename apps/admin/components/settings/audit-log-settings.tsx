"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/codelit/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PLAN_FEATURE_COPY, usePlanFeatures } from "@/lib/plan-features";
import { SettingsCardLoading } from "@/components/settings/settings-card";

export type AuditLogEvent = {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string;
  actor: { kind: "user" | "system"; name: string | null; email: string | null };
  createdAt: string;
};

type AuditLogPage = { items: AuditLogEvent[]; nextCursor: string | null };

/** Who did it, as the list shows it. */
export function auditActorLabel(actor: AuditLogEvent["actor"]): string {
  if (actor.kind === "system") return "CourseLit";
  return actor.name || actor.email || "A removed account";
}

/** Resource names as the rest of the admin calls them. */
const AUDIT_RESOURCE_NAMES: Record<string, string> = {
  api_key: "API key",
  coupon: "Discount code",
};

/** `school.updated` reads as "School updated", `coupon.created` as "Discount code created". */
export function auditActionLabel(action: string): string {
  const [resource = "", ...rest] = action.split(".");
  const named = AUDIT_RESOURCE_NAMES[resource];
  const words = (named ? [named, ...rest].join(" ") : action)
    .replace(/[._]+/g, " ")
    .trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : action;
}

/**
 * The school's audit log: who changed what and when, newest first
 * (docs/wip/plan-limits.md, section 4). A Business feature; on other plans
 * the API refuses it and this explains why.
 */
export function AuditLogSettings({ schoolId }: { schoolId: string | null }) {
  const features = usePlanFeatures(schoolId);
  const included = features.has("audit_log");
  const [items, setItems] = useState<AuditLogEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      if (!schoolId) return;
      setLoading(true);
      setError(null);
      try {
        const query = new URLSearchParams({ limit: "50" });
        if (cursor) query.set("cursor", cursor);
        const response = await fetch(
          `/api/v1/school/audit-events?${query.toString()}`,
          {
            credentials: "include",
            cache: "no-store",
            headers: { "x-school-id": schoolId },
          },
        );
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            details?: { reason?: string };
          } | null;
          throw new Error(
            body?.details?.reason === "plan_required"
              ? PLAN_FEATURE_COPY.audit_log
              : "Unable to load the audit log.",
          );
        }
        const page = (await response.json()) as AuditLogPage;
        setItems((current) => (cursor ? [...current, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (caught) {
        setError(
          caught instanceof Error ? caught.message : "Unable to load the audit log.",
        );
      } finally {
        setLoading(false);
      }
    },
    [schoolId],
  );

  useEffect(() => {
    if (features.loading || !included) return;
    void load(null);
  }, [features.loading, included, load]);

  // The first page (and the plan check before it) loads in place of the table.
  if (features.loading || (loading && items.length === 0 && !error)) {
    return <SettingsCardLoading label="Loading the audit log…" />;
  }

  if (!included) {
    return (
      <div className="space-y-1">
        <p className="text-sm">{PLAN_FEATURE_COPY.audit_log}</p>
        <p className="text-sm text-muted-foreground">
          It records who changed what in your school, and when.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {items.length === 0 && !loading && !error ? (
        <p className="text-sm text-muted-foreground">Nothing has been recorded yet.</p>
      ) : null}
      {items.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Resource</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((event) => (
              <TableRow key={event.id}>
                <TableCell className="whitespace-nowrap">
                  {new Date(event.createdAt).toLocaleString()}
                </TableCell>
                <TableCell title={event.actor.email ?? undefined}>
                  {auditActorLabel(event.actor)}
                </TableCell>
                <TableCell>{auditActionLabel(event.action)}</TableCell>
                <TableCell>
                  <span className="text-muted-foreground">{event.resourceType}</span>{" "}
                  <code className="font-mono text-xs break-all">
                    {event.resourceId}
                  </code>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      {nextCursor ? (
        <Button
          type="button"
          variant="outline"
          disabled={loading}
          onClick={() => void load(nextCursor)}
        >
          {loading ? "Loading…" : "Show older"}
        </Button>
      ) : null}
    </div>
  );
}
