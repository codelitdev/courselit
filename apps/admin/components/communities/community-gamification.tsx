"use client";

import { Badge } from "@codelitdev/design-system";
import { Pencil, Plus, Trash2, Trophy } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CourseLitLoadingIcon } from "@/components/loading";
import { useUnsavedChangesWarning } from "@/components/mails/unsaved-changes";
import { Button } from "@/components/ui/codelit/button";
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
import { Switch } from "@/components/ui/codelit/switch";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  CHALLENGE_STATUS_LABELS,
  type ChallengeForm,
  type CommunityChallenge,
  type CommunityGamificationSettings,
  challengeFormToBody,
  challengeGoalSummary,
  challengeToForm,
  emptyChallengeForm,
  POINT_FIELDS,
  type PointsDraft,
  pointsDirty,
  pointsDraft,
  pointsPayload,
} from "@/lib/community-gamification";
import {
  CommunityCard,
  type CommunityRequest,
  displayDate,
  errorMessage,
  SaveRow,
} from "./community-shared";

/** Any space; a select item can't have an empty value. */
const ANY_SPACE = "__any__";

/**
 * The "Points and leaderboard" card on the community's Details tab: the
 * gamification switch, what each activity is worth and the daily reaction cap.
 */
export function CommunityGamificationSettingsCard({
  communityId,
  request,
  setNotice,
  onEnabledChange,
}: {
  communityId: string;
  request: CommunityRequest;
  setNotice: (value: string | null) => void;
  onEnabledChange?: (enabled: boolean) => void;
}) {
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}/gamification`;
  const [settings, setSettings] = useState<CommunityGamificationSettings | null>(null);
  const [draft, setDraft] = useState<PointsDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<"switch" | "points" | null>(null);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    void request<CommunityGamificationSettings>(path)
      .then((body) => {
        if (!active) return;
        setSettings(body);
        setDraft(pointsDraft(body));
        onEnabledChange?.(body.enabled);
      })
      .catch((caught) => {
        if (active)
          setLoadError(errorMessage(caught, "Unable to load the points settings."));
      });
    return () => {
      active = false;
    };
  }, [path, request, onEnabledChange]);

  const dirty = settings && draft ? pointsDirty(settings, draft) : false;
  useUnsavedChangesWarning(dirty, savePoints);

  async function save(
    key: NonNullable<typeof saving>,
    body: Record<string, unknown>,
    done: string,
  ) {
    if (saving) return false;
    setSaving(key);
    try {
      const updated = await request<CommunityGamificationSettings>(path, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setSettings(updated);
      setDraft(pointsDraft(updated));
      onEnabledChange?.(updated.enabled);
      setNotice(done);
      return true;
    } catch (caught) {
      toast.error(errorMessage(caught, "Unable to save the change."));
      return false;
    } finally {
      setSaving(null);
    }
  }

  async function savePoints() {
    if (!draft) return false;
    const payload = pointsPayload(draft);
    if (!payload.ok) {
      toast.error(payload.error);
      return false;
    }
    return save("points", payload.body, "Point values saved. They apply from now on.");
  }

  const title = "Points and leaderboard";
  if (loadError) {
    return (
      <CommunityCard title={title}>
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      </CommunityCard>
    );
  }
  if (!settings || !draft) {
    return (
      <CommunityCard title={title}>
        <div className="flex justify-center py-4">
          <CourseLitLoadingIcon size={16} />
        </div>
      </CommunityCard>
    );
  }

  return (
    <CommunityCard
      title={title}
      description="Reward members for taking part with points, a leaderboard, streaks and challenges."
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <label htmlFor="community-gamification" className="text-sm font-medium">
            Turn on points and the leaderboard
          </label>
          <p
            id="community-gamification-description"
            className="mt-0.5 text-sm text-muted-foreground"
          >
            Members earn points for posting, commenting and the reactions they get, see
            a weekly, monthly and all-time leaderboard, their streak of active days, and
            your challenges. Only members who show in the member directory appear by
            name; others show as a hidden member. Banned and muted members drop off.
          </p>
        </div>
        <Switch
          id="community-gamification"
          className="mt-0.5"
          checked={settings.enabled}
          disabled={saving === "switch"}
          aria-describedby="community-gamification-description"
          onCheckedChange={(value) =>
            void save(
              "switch",
              { enabled: value },
              value
                ? "Points and the leaderboard are on."
                : "Points and the leaderboard are off. Members keep the points they earned.",
            )
          }
        />
      </div>
      <fieldset className="grid gap-3 border-t pt-4" disabled={saving === "points"}>
        <legend className="sr-only">Points for each activity</legend>
        <p className="text-sm font-medium">Points for each activity</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {POINT_FIELDS.map((field) => (
            <div key={field.key} className="flex items-center justify-between gap-3">
              <Label htmlFor={`points-${field.key}`} className="font-normal">
                {field.label}
              </Label>
              <Input
                id={`points-${field.key}`}
                inputMode="numeric"
                className="w-20 text-right"
                value={draft[field.key]}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, [field.key]: event.target.value } : current,
                  )
                }
              />
            </div>
          ))}
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="points-cap" className="font-normal">
              Most points from reactions a day
            </Label>
            <Input
              id="points-cap"
              inputMode="numeric"
              className="w-20 text-right"
              value={draft.cap}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, cap: event.target.value } : current,
                )
              }
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Reacting to your own content and voting in your own poll earn nothing. Deleted
          posts, comments and reactions take their points back.
        </p>
        <SaveRow
          dirty={dirty}
          saving={saving === "points"}
          label="Save points"
          onDiscard={() => setDraft(pointsDraft(settings))}
          onSave={() => void savePoints()}
        />
      </fieldset>
    </CommunityCard>
  );
}

type Space = { id: string; name: string };

/** The "Challenges" card: time-boxed goals members join from Home. */
export function CommunityChallengesCard({
  communityId,
  request,
  setNotice,
  gamificationEnabled,
}: {
  communityId: string;
  request: CommunityRequest;
  setNotice: (value: string | null) => void;
  gamificationEnabled: boolean;
}) {
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}/challenges`;
  const [challenges, setChallenges] = useState<CommunityChallenge[] | null>(null);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CommunityChallenge | "new" | null>(null);
  const [deleting, setDeleting] = useState<CommunityChallenge | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const body = await request<{ items: CommunityChallenge[] }>(path);
      setChallenges(body.items);
    } catch (caught) {
      setLoadError(errorMessage(caught, "Unable to load the challenges."));
    }
  }, [path, request]);

  useEffect(() => {
    void load();
    void request<{ items: Space[] }>("/api/v1/spaces")
      .then((body) => setSpaces(body.items))
      .catch(() => {
        // Without spaces, a challenge counts posts or comments in any space.
      });
  }, [load, request]);

  async function remove(challenge: CommunityChallenge) {
    setBusy(true);
    try {
      await request(`${path}/${encodeURIComponent(challenge.id)}`, {
        method: "DELETE",
      });
      setNotice(`Challenge “${challenge.title}” deleted.`);
      setDeleting(null);
      await load();
    } catch (caught) {
      toast.error(errorMessage(caught, "Unable to delete the challenge."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CommunityCard
      title="Challenges"
      description={
        gamificationEnabled
          ? "Time-boxed goals members join from Home, like three posts in a week. Members who reach the goal get a badge, a notification and any bonus points."
          : "Members see challenges while points and the leaderboard are on. You can prepare them now."
      }
      action={
        <Button type="button" size="sm" onClick={() => setEditing("new")}>
          <Plus className="size-4" aria-hidden="true" />
          New challenge
        </Button>
      }
    >
      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      ) : !challenges ? (
        <div className="flex justify-center py-4">
          <CourseLitLoadingIcon size={16} />
        </div>
      ) : challenges.length === 0 ? (
        <p className="text-sm text-muted-foreground">No challenges yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {challenges.map((challenge) => (
            <li key={challenge.id} className="flex items-start gap-3 p-3">
              <Trophy
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{challenge.title}</span>
                  <Badge
                    variant={challenge.status === "active" ? "success" : "neutral"}
                  >
                    {CHALLENGE_STATUS_LABELS[challenge.status]}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">
                  {challengeGoalSummary(challenge)}
                  {challenge.bonusPoints > 0
                    ? ` · ${challenge.bonusPoints} bonus points`
                    : ""}
                  {" · "}
                  {displayDate(challenge.startsAt)} to {displayDate(challenge.endsAt)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {challenge.participants} joined · {challenge.completions} completed
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Edit ${challenge.title}`}
                onClick={() => setEditing(challenge)}
              >
                <Pencil className="size-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Delete ${challenge.title}`}
                onClick={() => setDeleting(challenge)}
              >
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <ChallengeDialog
          path={path}
          request={request}
          spaces={spaces}
          editing={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved, created) => {
            setEditing(null);
            setNotice(
              created
                ? `Challenge “${saved.title}” created.`
                : `Challenge “${saved.title}” saved.`,
            );
            void load();
          }}
        />
      ) : null}
      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => (open ? null : setDeleting(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this challenge?</DialogTitle>
            <DialogDescription>
              “{deleting?.title}” and who joined it go away. Bonus points members
              already earned stay with them.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => deleting && void remove(deleting)}
            >
              {busy ? "Deleting…" : "Delete challenge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CommunityCard>
  );
}

function ChallengeDialog({
  path,
  request,
  spaces,
  editing,
  onClose,
  onSaved,
}: {
  path: string;
  request: CommunityRequest;
  spaces: Space[];
  editing: CommunityChallenge | null;
  onClose: () => void;
  onSaved: (challenge: CommunityChallenge, created: boolean) => void;
}) {
  const [form, setForm] = useState<ChallengeForm>(() =>
    editing ? challengeToForm(editing) : emptyChallengeForm(),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const update = (patch: Partial<ChallengeForm>) =>
    setForm((current) => ({ ...current, ...patch }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = challengeFormToBody(form);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const saved = await request<CommunityChallenge>(
        editing ? `${path}/${encodeURIComponent(editing.id)}` : path,
        { method: editing ? "PATCH" : "POST", body: JSON.stringify(result.body) },
      );
      onSaved(saved, !editing);
    } catch (caught) {
      setError(errorMessage(caught, "Unable to save the challenge."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit challenge" : "New challenge"}</DialogTitle>
            <DialogDescription>
              Posts and comments from the start count, even from before a member joins.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="challenge-title">Title</Label>
            <Input
              id="challenge-title"
              value={form.title}
              maxLength={120}
              placeholder="Share three wins this week"
              onChange={(event) => update({ title: event.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="challenge-description">Description (optional)</Label>
            <Textarea
              id="challenge-description"
              value={form.description}
              maxLength={2000}
              onChange={(event) => update({ description: event.target.value })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="challenge-starts">Starts</Label>
              <Input
                id="challenge-starts"
                type="datetime-local"
                value={form.startsAt}
                onChange={(event) => update({ startsAt: event.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="challenge-ends">Ends</Label>
              <Input
                id="challenge-ends"
                type="datetime-local"
                value={form.endsAt}
                onChange={(event) => update({ endsAt: event.target.value })}
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="challenge-count">Goal</Label>
              <Input
                id="challenge-count"
                inputMode="numeric"
                value={form.goalCount}
                onChange={(event) => update({ goalCount: event.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Of</Label>
              <Select
                value={form.goal}
                onValueChange={(value) =>
                  update({ goal: value as ChallengeForm["goal"] })
                }
              >
                <SelectTrigger aria-label="What counts">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="posts">Posts</SelectItem>
                  <SelectItem value="comments">Comments</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>In</Label>
              <Select
                value={form.spaceId || ANY_SPACE}
                onValueChange={(value) =>
                  update({ spaceId: value === ANY_SPACE ? "" : value })
                }
              >
                <SelectTrigger aria-label="Space">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY_SPACE}>Any space</SelectItem>
                  {spaces.map((space) => (
                    <SelectItem key={space.id} value={space.id}>
                      {space.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="challenge-bonus">Bonus points</Label>
            <Input
              id="challenge-bonus"
              inputMode="numeric"
              className="w-28"
              value={form.bonusPoints}
              onChange={(event) => update({ bonusPoints: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              Awarded once to each member who reaches the goal, while points are on.
            </p>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : editing ? "Save challenge" : "Create challenge"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
