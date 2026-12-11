"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import {
  LearnerButton,
  LearnerCheckbox,
  LearnerDialog,
  LearnerDialogContent,
  LearnerDialogDescription,
  LearnerDialogFooter,
  LearnerDialogHeader,
  LearnerDialogTitle,
  LearnerInput,
  LearnerLabel,
  LearnerRadioGroup,
  LearnerRadioGroupItem,
  LearnerText2,
  LearnerTextarea,
  LearnerCard,
  LearnerCardContent,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import {
  type CommunityRestriction,
  LEARNER_MODERATION_CHOICES,
  type LearnerModerationChoice,
  learnerModerationBody,
  MAX_MODERATION_DAYS,
  moderationDaysField,
} from "@/lib/community-moderation";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";

export type ModerationTarget = { profileId: string; name: string };

export type ModerationResult = { removedPosts: number; removedComments: number };

/**
 * A community moderator's dialog for the author of a post or comment: mute,
 * suspend, ban, remove everything they wrote, or undo a mute or ban.
 */
export function LearnerModerateMemberDialog({
  communityId,
  target,
  onClose,
  onDone,
}: {
  communityId: string;
  target: ModerationTarget | null;
  onClose: () => void;
  /** After a change, with how many of the member's posts and comments went away. */
  onDone: (outcome: ModerationResult & { target: ModerationTarget }) => void;
}) {
  const t = useTranslations("community.moderation");
  const tc = useTranslations("common");
  const errorText = useLearnerErrorMessage();
  const [choice, setChoice] = useState<LearnerModerationChoice>("mute");
  const [days, setDays] = useState("");
  const [reason, setReason] = useState("");
  const [removeContent, setRemoveContent] = useState(false);
  const [daysError, setDaysError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    setChoice("mute");
    setDays("");
    setReason("");
    setRemoveContent(false);
    setDaysError(false);
  }, [target]);

  const daysField = moderationDaysField(choice);

  async function submit() {
    if (!target) return;
    const built = learnerModerationBody({ choice, days, reason, removeContent });
    if (!built.ok) {
      setDaysError(true);
      return;
    }
    setBusy(true);
    try {
      const result = await requestJson<ModerationResult>(
        `/api/v1/learner/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(target.profileId)}/moderation`,
        { method: "POST", body: JSON.stringify(built.body) },
      );
      toast.success(
        choice === "removeContent"
          ? t("done.removeContent", {
              name: target.name,
              posts: result.removedPosts,
              comments: result.removedComments,
            })
          : t(`done.${choice}`, { name: target.name }),
      );
      onDone({ ...result, target });
      onClose();
    } catch (caught) {
      toast.error(errorText(caught, t("failed", { name: target.name })));
    } finally {
      setBusy(false);
    }
  }

  return (
    <LearnerDialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <LearnerDialogContent>
        <LearnerDialogHeader>
          <LearnerDialogTitle>{t("title", { name: target?.name ?? "" })}</LearnerDialogTitle>
          <LearnerDialogDescription>{t("description")}</LearnerDialogDescription>
        </LearnerDialogHeader>
        <LearnerRadioGroup
          value={choice}
          onValueChange={(value) => {
            setChoice(value as LearnerModerationChoice);
            setDaysError(false);
          }}
          aria-label={t("actionLabel")}
          disabled={busy}
          className="grid gap-2"
        >
          {LEARNER_MODERATION_CHOICES.map((option) => (
            <div key={option} className="flex items-start gap-3">
              <LearnerRadioGroupItem
                id={`moderation-${option}`}
                value={option}
                className="mt-0.5 shrink-0"
              />
              <LearnerLabel htmlFor={`moderation-${option}`}>
                {t(`actions.${option}`)}
              </LearnerLabel>
            </div>
          ))}
        </LearnerRadioGroup>
        {daysField ? (
          <div className="grid gap-2">
            <LearnerLabel htmlFor="moderation-days">
              {daysField === "required" ? t("days") : t("daysOptional")}
            </LearnerLabel>
            <LearnerInput
              id="moderation-days"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_MODERATION_DAYS}
              value={days}
              disabled={busy}
              error={daysError}
              onChange={(event) => {
                setDays(event.target.value);
                setDaysError(false);
              }}
            />
            {daysError ? (
              <LearnerText2 className="text-destructive" role="alert">
                {t("daysInvalid")}
              </LearnerText2>
            ) : null}
          </div>
        ) : null}
        {choice === "ban" || choice === "suspend" ? (
          <div className="flex items-start gap-3">
            <LearnerCheckbox
              id="moderation-remove-content"
              checked={removeContent}
              disabled={busy}
              onCheckedChange={(checked) => setRemoveContent(checked === true)}
              className="mt-0.5"
            />
            <LearnerLabel htmlFor="moderation-remove-content">
              {t("alsoRemoveContent")}
            </LearnerLabel>
          </div>
        ) : null}
        <div className="grid gap-2">
          <LearnerLabel htmlFor="moderation-reason">{t("reason")}</LearnerLabel>
          <LearnerTextarea
            id="moderation-reason"
            value={reason}
            disabled={busy}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t("reasonPlaceholder")}
            rows={3}
            maxLength={2000}
            className="w-full resize-y"
          />
        </div>
        <LearnerDialogFooter>
          <LearnerButton type="button" variant="outline" disabled={busy} onClick={onClose}>
            {tc("cancel")}
          </LearnerButton>
          <LearnerButton
            type="button"
            variant={choice === "unmute" || choice === "unban" ? "default" : "destructive"}
            disabled={busy}
            onClick={() => void submit()}
          >
            {t("confirm")}
          </LearnerButton>
        </LearnerDialogFooter>
      </LearnerDialogContent>
    </LearnerDialog>
  );
}

/** What a banned, suspended or muted learner is told instead of the composer. */
export function useCommunityRestrictionText() {
  const t = useTranslations("community.restrictions");
  const format = useFormatter();
  return (restriction: CommunityRestriction, community: string): string | null => {
    if (!restriction) return null;
    const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "long" });
    switch (restriction.kind) {
      case "banned":
        return t("banned", { community });
      case "suspended":
        return t("suspended", { community, date: date(restriction.until) });
      case "muted":
        return restriction.until
          ? t("mutedUntil", { community, date: date(restriction.until) })
          : t("muted", { community });
    }
  };
}

export function CommunityRestrictionNotice({
  restriction,
  community,
}: {
  restriction: CommunityRestriction;
  community: string;
}) {
  const text = useCommunityRestrictionText()(restriction, community);
  if (!text) return null;
  return (
    <LearnerCard>
      <LearnerCardContent>
        <LearnerText2 role="status">{text}</LearnerText2>
      </LearnerCardContent>
    </LearnerCard>
  );
}

/** Shown in place of the comment composer once a moderator turns comments off. */
export function CommentsLockedNotice() {
  const t = useTranslations("community.feed");
  return (
    <LearnerCard>
      <LearnerCardContent>
        <LearnerText2 role="status">{t("commentsLocked")}</LearnerText2>
      </LearnerCardContent>
    </LearnerCard>
  );
}

/**
 * Shown above the comment composer on a locked post to whoever may still
 * write there (a moderator or a team member who moderates).
 */
export function CommentsLockedModeratorNote() {
  const t = useTranslations("community.feed");
  return (
    <LearnerText2 className="text-muted-foreground" role="status">
      {t("commentsLockedForMembers")}
    </LearnerText2>
  );
}
