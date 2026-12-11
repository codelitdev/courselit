"use client";

import { PlatformSegmentedFilter } from "@courselit/components-library";
import {
  CalendarClock,
  ChartBar,
  FileText,
  Pencil,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  COMMUNITY_POLL_MAX_DURATION_DAYS,
  COMMUNITY_POLL_MAX_OPTIONS,
} from "@courselit/api-contract/community-polls";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CourseLitLoading } from "@/components/loading";
import { RichTextEditor } from "@/components/products/rich-text-editor";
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
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import {
  type CommunityPostDraft,
  type CommunityPostDraftForm,
  type DraftPollForm,
  draftContentBody,
  draftFailureMessage,
  draftFormIsComplete,
  draftPollError,
  draftScheduleBody,
  draftToForm,
  emptyDraftForm,
  emptyDraftPoll,
  formatDraftSchedule,
} from "@/lib/community-post-drafts";
import { scheduleTimeZone, timeZoneOptions } from "@/lib/events";
import {
  CommunityCard,
  communityEditorContent,
  communityPlainText,
  type CommunityRequest,
  errorMessage,
  relativeDay,
  StatusBadge,
} from "./community-shared";

type Filter = "all" | "scheduled" | "draft";
type Space = { id: string; name: string };
/** null: the list; "new": a new post; otherwise the draft being edited. */
type Editing = null | "new" | CommunityPostDraft;

const DRAFTS_PATH = "/api/v1/community-post-drafts";

/**
 * Drafts and scheduled posts. The team writes a post now and publishes it
 * later, by hand or at a set time; the worker publishes due posts and only
 * then are members notified. Learners never see a draft.
 */
export function CommunityPosts({
  schoolId,
  schoolTimeZone,
  request,
  setNotice,
  setError,
}: {
  schoolId: string;
  /** New posts are scheduled in the school's time zone, else the viewer's. */
  schoolTimeZone?: string | null;
  request: CommunityRequest;
  setNotice: (value: string | null) => void;
  setError: (value: string | null) => void;
}) {
  const [drafts, setDrafts] = useState<CommunityPostDraft[]>([]);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Editing>(null);
  const [toPublish, setToPublish] = useState<CommunityPostDraft | null>(null);
  const [toDelete, setToDelete] = useState<CommunityPostDraft | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [draftBody, spaceBody] = await Promise.all([
      request<{ items?: CommunityPostDraft[] }>(DRAFTS_PATH),
      request<{ items?: Space[] }>("/api/v1/spaces"),
    ]);
    setDrafts(draftBody.items ?? []);
    setSpaces(spaceBody.items ?? []);
  }, [request]);

  useEffect(() => {
    let active = true;
    void load()
      .catch((caught) => {
        if (active) setError(errorMessage(caught, "Unable to load posts."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [load, setError]);

  const counts = useMemo(
    () => ({
      scheduled: drafts.filter((draft) => draft.status === "scheduled").length,
      draft: drafts.filter((draft) => draft.status === "draft").length,
    }),
    [drafts],
  );
  const shown = drafts.filter((draft) => filter === "all" || draft.status === filter);

  async function publish(draft: CommunityPostDraft) {
    setBusy(true);
    try {
      await request(`${DRAFTS_PATH}/${encodeURIComponent(draft.id)}/publish`, {
        method: "POST",
      });
      setNotice("Post published. Members following the space were notified.");
      setToPublish(null);
      setEditing(null);
      await load();
    } catch (caught) {
      setError(errorMessage(caught, "Unable to publish the post."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(draft: CommunityPostDraft) {
    setBusy(true);
    try {
      await request(`${DRAFTS_PATH}/${encodeURIComponent(draft.id)}`, {
        method: "DELETE",
      });
      setNotice(
        draft.status === "scheduled" ? "Scheduled post deleted." : "Draft deleted.",
      );
      setToDelete(null);
      await load();
    } catch (caught) {
      setError(errorMessage(caught, "Unable to delete the post."));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-xl border bg-card p-12 text-center text-sm text-muted-foreground">
        <CourseLitLoading />
      </div>
    );
  }

  const composer = editing ? (
    <DraftComposer
      key={editing === "new" ? "new" : editing.id}
      schoolId={schoolId}
      schoolTimeZone={schoolTimeZone}
      draft={editing === "new" ? null : editing}
      spaces={spaces}
      request={request}
      setError={setError}
      onCancel={() => setEditing(null)}
      onSaved={async (message) => {
        setNotice(message);
        setEditing(null);
        await load();
      }}
      onPublish={(draft) => {
        // Saved now: later saves update it instead of making another.
        setEditing(draft);
        setToPublish(draft);
      }}
    />
  ) : null;

  const list = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PlatformSegmentedFilter
          ariaLabel="Show posts"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "all", label: "All" },
            { value: "scheduled", label: "Scheduled", count: counts.scheduled || null },
            { value: "draft", label: "Drafts", count: counts.draft || null },
          ]}
        />
        <Button
          type="button"
          onClick={() => setEditing("new")}
          disabled={spaces.length === 0}
        >
          <Plus /> New post
        </Button>
      </div>
      {shown.length === 0 ? (
        <CommunityCard
          title={filter === "scheduled" ? "Nothing scheduled" : "No drafts yet"}
          description="Write a post now and publish it later, or schedule it for a set time, such as a weekly prompt every Monday at 9:00. Members only see it, and are only notified, once it's published."
        />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {shown.map((draft) => {
            const failure = draftFailureMessage(draft.failureReason);
            const schedule = formatDraftSchedule(draft);
            return (
              <li key={draft.id} className="flex flex-wrap items-start gap-4 p-4">
                <div className="mt-0.5 text-muted-foreground" aria-hidden="true">
                  {draft.status === "scheduled" ? (
                    <CalendarClock className="size-5" />
                  ) : (
                    <FileText className="size-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">
                      {draft.title || "Untitled post"}
                    </span>
                    {draft.status === "scheduled" ? (
                      <StatusBadge tone="success">Scheduled</StatusBadge>
                    ) : (
                      <StatusBadge tone="muted">Draft</StatusBadge>
                    )}
                  </div>
                  <p className="line-clamp-1 text-sm text-muted-foreground">
                    {communityPlainText(draft.content) || "No text yet"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {draft.spaceName ? `In ${draft.spaceName}` : "No space"}
                    {draft.author ? ` · As ${draft.author.name}` : ""}
                    {draft.poll ? " · With a poll" : ""}
                    {schedule
                      ? ` · ${schedule}`
                      : ` · Edited ${relativeDay(draft.updatedAt)}`}
                  </p>
                  {failure ? (
                    <p role="status" className="text-xs text-destructive">
                      {failure}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Edit ${draft.title || "post"}`}
                    onClick={() => setEditing(draft)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Publish ${draft.title || "post"} now`}
                    disabled={!draft.spaceId || !draft.title.trim()}
                    onClick={() => setToPublish(draft)}
                  >
                    <Send />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${draft.title || "post"}`}
                    onClick={() => setToDelete(draft)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );

  return (
    <div className="space-y-4">
      {composer ?? list}
      {/* Outside the composer and list, so the composer can ask too. */}
      <Dialog
        open={Boolean(toPublish)}
        onOpenChange={(open) => !open && setToPublish(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish this post now?</DialogTitle>
            <DialogDescription>
              It goes out in {toPublish?.spaceName ?? "its space"} right away, and
              members following the space are notified.
              {toPublish?.repeat === "weekly"
                ? " Its weekly schedule carries on."
                : " It's removed from your drafts."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setToPublish(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => toPublish && void publish(toPublish)}
            >
              {busy ? "Publishing…" : "Publish now"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(toDelete)}
        onOpenChange={(open) => !open && setToDelete(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this post?</DialogTitle>
            <DialogDescription>
              {toDelete?.status === "scheduled"
                ? "It won't be published, and its schedule stops. Posts it already published stay."
                : "The draft is deleted for good."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setToDelete(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => toDelete && void remove(toDelete)}
            >
              {busy ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DraftComposer({
  schoolId,
  schoolTimeZone,
  draft,
  spaces,
  request,
  setError,
  onCancel,
  onSaved,
  onPublish,
}: {
  schoolId: string;
  schoolTimeZone?: string | null;
  draft: CommunityPostDraft | null;
  spaces: Space[];
  request: CommunityRequest;
  setError: (value: string | null) => void;
  onCancel: () => void;
  onSaved: (message: string) => Promise<void>;
  onPublish: (draft: CommunityPostDraft) => void;
}) {
  const [form, setForm] = useState<CommunityPostDraftForm>(() => {
    const zone = scheduleTimeZone(schoolTimeZone);
    return draft ? draftToForm(draft, zone) : emptyDraftForm(spaces[0]?.id ?? "", zone);
  });
  const [saving, setSaving] = useState(false);
  const zones = useMemo(() => timeZoneOptions(form.timeZone), [form.timeZone]);
  const hasText = communityPlainText(form.content).length > 0;
  const complete = draftFormIsComplete(form, hasText);
  const update = (patch: Partial<CommunityPostDraftForm>) =>
    setForm((current) => ({ ...current, ...patch }));

  /** Saves the text, then the schedule (or its removal); returns the saved draft. */
  async function save(): Promise<CommunityPostDraft | null> {
    const pollError = draftPollError(form.poll);
    if (pollError) {
      setError(pollError);
      return null;
    }
    const schedule = form.when === "schedule" ? draftScheduleBody(form) : null;
    if (schedule && !schedule.ok) {
      setError(schedule.error);
      return null;
    }
    if (form.when === "schedule" && !complete) {
      setError("Add a title and some text before scheduling.");
      return null;
    }
    setSaving(true);
    setError(null);
    try {
      let saved = draft
        ? await request<CommunityPostDraft>(
            `${DRAFTS_PATH}/${encodeURIComponent(draft.id)}`,
            {
              method: "PATCH",
              body: JSON.stringify(draftContentBody(form)),
            },
          )
        : await request<CommunityPostDraft>(DRAFTS_PATH, {
            method: "POST",
            body: JSON.stringify(draftContentBody(form)),
          });
      const path = `${DRAFTS_PATH}/${encodeURIComponent(saved.id)}`;
      if (schedule?.ok) {
        saved = await request<CommunityPostDraft>(`${path}/schedule`, {
          method: "POST",
          body: JSON.stringify(schedule.body),
        });
      } else if (saved.status === "scheduled") {
        saved = await request<CommunityPostDraft>(`${path}/unschedule`, {
          method: "POST",
        });
      }
      return saved;
    } catch (caught) {
      setError(errorMessage(caught, "Unable to save the post."));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await save();
    if (!saved) return;
    await onSaved(
      saved.status === "scheduled"
        ? `Post scheduled for ${formatDraftSchedule(saved)}.`
        : "Draft saved.",
    );
  }

  async function saveAndPublish() {
    if (!complete) {
      setError("Add a title and some text before publishing.");
      return;
    }
    const saved = await save();
    if (saved) onPublish(saved);
  }

  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)}>
      <CommunityCard
        title={draft ? "Edit post" : "New post"}
        description="Only the team sees it until it's published."
      >
        <div className="space-y-2">
          <Label>Space</Label>
          <Select
            value={form.spaceId}
            onValueChange={(value) => update({ spaceId: value })}
          >
            <SelectTrigger aria-label="Space">
              <SelectValue placeholder="Pick a space" />
            </SelectTrigger>
            <SelectContent>
              {spaces.map((space) => (
                <SelectItem key={space.id} value={space.id}>
                  {space.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="draft-title">Title</Label>
          <Input
            id="draft-title"
            value={form.title}
            maxLength={300}
            onChange={(change) => update({ title: change.target.value })}
            placeholder="This week's prompt"
          />
        </div>
        <div className="space-y-2">
          <Label>Post</Label>
          <RichTextEditor
            school={{ id: schoolId }}
            purpose="community_content"
            initialContent={communityEditorContent(form.content)}
            onChange={(document) => update({ content: JSON.stringify(document) })}
            placeholder="What do you want to share?"
            className="rounded-md border bg-card"
            contentClassName="max-w-none"
            editorClassName="min-h-[160px]"
          />
        </div>
      </CommunityCard>

      <DraftPollCard poll={form.poll} onChange={(poll) => update({ poll })} />

      <CommunityCard
        title="When"
        description="Members are notified when it's published, not before."
      >
        <Select
          value={form.when}
          onValueChange={(value) =>
            update({ when: value as CommunityPostDraftForm["when"] })
          }
        >
          <SelectTrigger aria-label="When to publish">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="draft">Keep as a draft</SelectItem>
            <SelectItem value="schedule">Schedule</SelectItem>
          </SelectContent>
        </Select>
        {form.when === "schedule" ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="draft-scheduled-at">Date and time</Label>
                <Input
                  id="draft-scheduled-at"
                  type="datetime-local"
                  value={form.scheduledAt}
                  onChange={(change) => update({ scheduledAt: change.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label>Time zone</Label>
                <Select
                  value={form.timeZone}
                  onValueChange={(value) => update({ timeZone: value })}
                >
                  <SelectTrigger aria-label="Time zone">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {zones.map((zone) => (
                      <SelectItem key={zone} value={zone}>
                        {zone.replace(/_/g, " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="draft-repeat"
                checked={form.repeat === "weekly"}
                onCheckedChange={(checked) =>
                  update({ repeat: checked === true ? "weekly" : "none" })
                }
              />
              <Label htmlFor="draft-repeat">Repeat every week at this time</Label>
            </div>
          </>
        ) : null}
      </CommunityCard>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void saveAndPublish()}
          disabled={saving || !complete}
        >
          <Send /> Publish now
        </Button>
        <Button type="submit" disabled={saving || !form.spaceId}>
          {saving ? "Saving…" : form.when === "schedule" ? "Schedule" : "Save draft"}
        </Button>
      </div>
    </form>
  );
}

/** The post's poll: members vote once it is published. */
function DraftPollCard({
  poll,
  onChange,
}: {
  poll: DraftPollForm | null;
  onChange: (poll: DraftPollForm | null) => void;
}) {
  if (!poll) {
    return (
      <CommunityCard
        title="Poll"
        description="Ask members to vote, for example on a time for the next call."
      >
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          onClick={() => onChange(emptyDraftPoll())}
        >
          <ChartBar /> Add a poll
        </Button>
      </CommunityCard>
    );
  }
  const setOption = (index: number, value: string) =>
    onChange({
      ...poll,
      options: poll.options.map((option, at) => (at === index ? value : option)),
    });
  return (
    <CommunityCard
      title="Poll"
      description="Members see the results after they vote. Once anyone voted, the options can't change."
    >
      <div className="space-y-2">
        <Label htmlFor="draft-poll-question">Question (optional)</Label>
        <Input
          id="draft-poll-question"
          value={poll.question}
          maxLength={300}
          placeholder="Uses the post's title if left empty"
          onChange={(change) => onChange({ ...poll, question: change.target.value })}
        />
      </div>
      <div className="space-y-2">
        <Label>Options</Label>
        {poll.options.map((option, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: options are edited in place by position.
          <div key={index} className="flex items-center gap-2">
            <Input
              value={option}
              maxLength={100}
              aria-label={`Option ${index + 1}`}
              placeholder={`Option ${index + 1}`}
              onChange={(change) => setOption(index, change.target.value)}
            />
            {poll.options.length > 2 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Remove option ${index + 1}`}
                onClick={() =>
                  onChange({
                    ...poll,
                    options: poll.options.filter((_, at) => at !== index),
                  })
                }
              >
                <X />
              </Button>
            ) : null}
          </div>
        ))}
        {poll.options.length < COMMUNITY_POLL_MAX_OPTIONS ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange({ ...poll, options: [...poll.options, ""] })}
          >
            <Plus /> Add option
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id="draft-poll-multiple"
          checked={poll.multipleChoice}
          onCheckedChange={(checked) =>
            onChange({ ...poll, multipleChoice: checked === true })
          }
        />
        <Label htmlFor="draft-poll-multiple">Members can pick more than one</Label>
      </div>
      <div className="space-y-2 sm:max-w-xs">
        <Label htmlFor="draft-poll-days">Voting lasts (days, optional)</Label>
        <Input
          id="draft-poll-days"
          type="number"
          min={1}
          max={COMMUNITY_POLL_MAX_DURATION_DAYS}
          value={poll.durationDays}
          placeholder="Until you end it"
          onChange={(change) =>
            onChange({ ...poll, durationDays: change.target.value })
          }
        />
        <p className="text-xs text-muted-foreground">
          Counted from when the post is published, so a weekly post gets a fresh poll
          each week.
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        className="w-fit"
        onClick={() => onChange(null)}
      >
        <Trash2 /> Remove poll
      </Button>
    </CommunityCard>
  );
}
