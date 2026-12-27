"use client";

import {
  Ban,
  History,
  MicOff,
  MoreHorizontal,
  Trash2,
  Undo2,
  Volume2,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CourseLitInlineLoading } from "@/components/loading";
import { Button } from "@/components/ui/codelit/button";
import { Checkbox } from "@/components/ui/codelit/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/codelit/dropdown-menu";
import { Input } from "@/components/ui/codelit/input";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  billingContinuesWarning,
  MAX_MODERATION_DAYS,
  type ModerationAction,
  type ModerationEvent,
  moderationActionsFor,
  moderationDialogCopy,
  moderationEventText,
  moderationRequest,
} from "@/lib/community-moderation";
import {
  type CommunityRequest,
  errorMessage,
  type Membership,
} from "./community-shared";

type ModerationResult = {
  membership: Membership;
  removedPosts: number;
  removedComments: number;
  billingContinues: boolean;
};

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(iso));
const formatDateTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));

/**
 * Ban, suspend, mute and clean up after a member, and their moderation
 * history: the "more" menu at the end of a member's row.
 */
export function MemberModerationMenu({
  member,
  name,
  request,
  onChanged,
  setNotice,
  setError,
}: {
  member: Membership;
  name: string;
  request: CommunityRequest;
  onChanged: (membership: Membership) => void;
  setNotice: (value: string | null) => void;
  setError: (value: string | null) => void;
}) {
  const [action, setAction] = useState<ModerationAction | null>(null);
  const [days, setDays] = useState("");
  const [reason, setReason] = useState("");
  const [removeContent, setRemoveContent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ModerationEvent[] | null>(null);
  const available = moderationActionsFor(member);
  const path = `/api/v1/community-memberships/${encodeURIComponent(member.id)}`;

  function open(next: ModerationAction) {
    setAction(next);
    setDays(next === "suspend" ? "7" : "");
    setReason("");
    setRemoveContent(false);
    setDialogError(null);
  }

  function done(result: ModerationResult, message: string) {
    onChanged(result.membership);
    setNotice(
      result.billingContinues
        ? `${message} Their subscription keeps renewing: cancel it with your payment provider to stop billing.`
        : message,
    );
  }

  async function confirm() {
    if (!action || busy) return;
    const built = moderationRequest(action, { days, reason, removeContent });
    if (!built.ok) {
      setDialogError(built.error);
      return;
    }
    setBusy(true);
    setDialogError(null);
    try {
      const result = await request<ModerationResult>(`${path}/${built.verb}`, {
        method: "POST",
        body: JSON.stringify(built.body),
      });
      const removed =
        result.removedPosts || result.removedComments
          ? ` Removed ${result.removedPosts} posts and ${result.removedComments} comments.`
          : "";
      done(
        result,
        action === "mute"
          ? `${name} is muted.`
          : action === "remove_content"
            ? `Removed ${result.removedPosts} posts and ${result.removedComments} comments by ${name}.`
            : `${name} is ${action === "suspend" ? "suspended" : "banned"}.${removed}`,
      );
      setAction(null);
    } catch (caught) {
      setDialogError(errorMessage(caught, "Unable to moderate this member."));
    } finally {
      setBusy(false);
    }
  }

  async function lift(verb: "unban" | "unmute") {
    setBusy(true);
    try {
      const result = await request<ModerationResult>(`${path}/${verb}`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      done(result, verb === "unban" ? `${name} is back in.` : `${name} is unmuted.`);
    } catch (caught) {
      setError(errorMessage(caught, "Unable to update the membership."));
    } finally {
      setBusy(false);
    }
  }

  async function openHistory() {
    setHistoryOpen(true);
    setHistory(null);
    try {
      const body = await request<{ items: ModerationEvent[] }>(`${path}/moderation`);
      setHistory(body.items);
    } catch (caught) {
      setHistoryOpen(false);
      setError(errorMessage(caught, "Unable to load the moderation history."));
    }
  }

  const copy = action ? moderationDialogCopy(action, name) : null;
  const warning = action ? billingContinuesWarning(member, action) : null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-label={`Moderate ${name}`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {available.unban ? (
            <DropdownMenuItem onSelect={() => void lift("unban")}>
              <Undo2 /> {member.bannedUntil ? "End suspension" : "Unban"}
            </DropdownMenuItem>
          ) : null}
          {available.unmute ? (
            <DropdownMenuItem onSelect={() => void lift("unmute")}>
              <Volume2 /> Unmute
            </DropdownMenuItem>
          ) : null}
          {available.mute ? (
            <DropdownMenuItem onSelect={() => open("mute")}>
              <MicOff /> Mute…
            </DropdownMenuItem>
          ) : null}
          {available.suspend ? (
            <DropdownMenuItem onSelect={() => open("suspend")}>
              <Ban /> Suspend…
            </DropdownMenuItem>
          ) : null}
          {available.ban ? (
            <DropdownMenuItem className="text-destructive" onSelect={() => open("ban")}>
              <Ban /> Ban…
            </DropdownMenuItem>
          ) : null}
          {available.removeContent ? (
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => open("remove_content")}
            >
              <Trash2 /> Remove all posts and comments…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void openHistory()}>
            <History /> Moderation history
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={Boolean(action)} onOpenChange={(next) => !next && setAction(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy?.title}</DialogTitle>
            <DialogDescription>{copy?.description}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            {action === "suspend" || action === "mute" ? (
              <div className="field">
                <label htmlFor="moderation-days">
                  {action === "suspend" ? "Days" : "Days (optional)"}
                </label>
                <Input
                  id="moderation-days"
                  type="number"
                  min={1}
                  max={MAX_MODERATION_DAYS}
                  inputMode="numeric"
                  value={days}
                  required={action === "suspend"}
                  placeholder={action === "mute" ? "Until unmuted" : undefined}
                  onChange={(event) => setDays(event.target.value)}
                />
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="moderation-reason">Reason (optional)</label>
              <Textarea
                id="moderation-reason"
                maxLength={2000}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Only your team sees this, in the member's moderation history."
              />
            </div>
            {action === "ban" || action === "suspend" ? (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={removeContent}
                  onCheckedChange={(checked) => setRemoveContent(checked === true)}
                />
                Also remove all their posts and comments
              </label>
            ) : null}
            {warning ? (
              <p
                role="note"
                className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
              >
                {warning}{" "}
                <Link className="underline" href="/settings/payment">
                  Payment settings
                </Link>
              </p>
            ) : null}
            {dialogError ? (
              <p role="alert" className="text-sm text-destructive">
                {dialogError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAction(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {copy?.confirm}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Moderation history</DialogTitle>
            <DialogDescription>
              What was done about {name} in this community, newest first.
            </DialogDescription>
          </DialogHeader>
          {history === null ? (
            <CourseLitInlineLoading label="Loading history…" />
          ) : history.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <ol className="max-h-96 space-y-3 overflow-y-auto text-sm">
              {history.map((event) => (
                <li key={event.id} className="rounded-md border px-3 py-2">
                  <p className="font-medium">
                    {moderationEventText(event, formatDate)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {event.actor
                      ? `${event.actor.name}${event.actor.kind === "moderator" ? " (community moderator)" : ""}`
                      : "Someone no longer here"}{" "}
                    · {formatDateTime(event.createdAt)}
                  </p>
                  {event.reason ? <p className="mt-1">“{event.reason}”</p> : null}
                </li>
              ))}
            </ol>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
