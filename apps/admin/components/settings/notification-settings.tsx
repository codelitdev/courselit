"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { SettingsCardLoading } from "@/components/settings/settings-card";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/codelit/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Preference = {
  type: string;
  appEnabled: boolean;
  emailEnabled: boolean;
};

const TYPE_LABELS: Record<string, string> = {
  community_post_created: "New community posts",
  community_comment: "New comments",
  community_reply: "New replies",
  community_mention: "Mentions of you in posts and comments",
  community_direct_message: "Direct messages to you in the community",
  community_content_reported: "Reported posts, comments and replies",
  community_membership_requested: "Community membership requests",
  community_joined: "New community members",
  new_sale: "New sales, refunds and cancelled subscriptions",
  new_enrolment: "New free enrollments",
  community_member_left: "Paying members leaving the community",
  checkout_refused: "Checkouts your payment provider refused",
  plan_change_cancel_failed:
    "Previous subscriptions your payment provider didn't cancel when a member changed plans",
  account_deletion_requested: "Learners asking to delete their account",
};

/** Lets a team member choose which activity notifies them in the app and
 * by email. */
export function NotificationSettings({ schoolId }: { schoolId: string | null }) {
  const [items, setItems] = useState<Preference[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    fetch("/api/v1/notification-preferences", {
      credentials: "include",
      cache: "no-store",
      headers: { "x-school-id": schoolId },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load notification settings.");
        return (await response.json()) as { items?: Preference[] };
      })
      .then((body) => {
        if (active) setItems(body.items ?? []);
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load notification settings.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  async function update(type: string, patch: Partial<Omit<Preference, "type">>) {
    const current = items?.find((item) => item.type === type);
    if (!current || !schoolId) return;
    const next = { ...current, ...patch };
    setItems((list) => list?.map((item) => (item.type === type ? next : item)) ?? null);
    const response = await fetch(
      `/api/v1/notification-preferences/${encodeURIComponent(type)}`,
      {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({
          appEnabled: next.appEnabled,
          emailEnabled: next.emailEnabled,
        }),
      },
    ).catch(() => null);
    if (!response?.ok) {
      setItems(
        (list) => list?.map((item) => (item.type === type ? current : item)) ?? null,
      );
      toast.error("Unable to save the notification setting.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
        <CardDescription>
          Choose what you hear about in the app and by email. These settings apply only
          to you.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {!error && !items ? (
          <SettingsCardLoading label="Loading notification settings…" />
        ) : null}
        {items ? (
          <Table framed={false}>
            <TableHeader>
              <TableRow>
                <TableHead>Activity</TableHead>
                <TableHead className="w-24 text-center">In app</TableHead>
                <TableHead className="w-24 text-center">Email</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const label = TYPE_LABELS[item.type] ?? item.type;
                return (
                  <TableRow key={item.type}>
                    <TableCell>{label}</TableCell>
                    <TableCell className="text-center">
                      <Switch
                        aria-label={`${label} in app`}
                        checked={item.appEnabled}
                        onCheckedChange={(checked) =>
                          void update(item.type, { appEnabled: checked })
                        }
                      />
                    </TableCell>
                    <TableCell className="text-center">
                      <Switch
                        aria-label={`${label} by email`}
                        checked={item.emailEnabled}
                        onCheckedChange={(checked) =>
                          void update(item.type, { emailEnabled: checked })
                        }
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}
      </CardContent>
    </Card>
  );
}
