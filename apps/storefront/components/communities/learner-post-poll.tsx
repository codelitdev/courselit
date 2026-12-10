"use client";

import { communityPollPercent } from "@courselit/api-contract/community-polls";
import { Check, ChartBar } from "lucide-react";
import { useId, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import {
  LearnerAlertDialog,
  LearnerAlertDialogAction,
  LearnerAlertDialogCancel,
  LearnerAlertDialogContent,
  LearnerAlertDialogDescription,
  LearnerAlertDialogFooter,
  LearnerAlertDialogHeader,
  LearnerAlertDialogTitle,
  LearnerButton as Button,
  LearnerCaption,
  LearnerCard,
  LearnerCardContent,
  LearnerCheckbox,
  LearnerLabel,
  LearnerRadioGroup,
  LearnerRadioGroupItem,
  LearnerText2,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import { type CommunityPollView, pollSelection } from "@/lib/community-polls";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";
import { announceCommunityActivity } from "@/lib/learner-community-activity";

/**
 * A post's poll: members pick and vote, then see the results; they can change
 * or take back their vote while it is open. The author and moderators may end
 * voting early. Who voted for what is never shown.
 */
export function LearnerPostPoll({
  postId,
  title,
  poll,
  onChange,
}: {
  postId: string;
  /** The post's title, the question when the poll has none. */
  title: string;
  poll: CommunityPollView;
  onChange: (poll: CommunityPollView) => void;
}) {
  const t = useTranslations("community.polls");
  const tc = useTranslations("common");
  const format = useFormatter();
  const errorText = useLearnerErrorMessage();
  const id = useId();
  const voted = poll.viewerOptionIds.length > 0;
  const [changing, setChanging] = useState(false);
  const [selected, setSelected] = useState<string[]>(poll.viewerOptionIds);
  const [busy, setBusy] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const choosing = poll.canVote && (!voted || changing);

  async function vote(optionIds: string[]) {
    setBusy(true);
    try {
      const body = await requestJson<{ poll: CommunityPollView }>(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/poll/vote`,
        { method: "PUT", body: JSON.stringify({ optionIds }) },
      );
      onChange(body.poll);
      announceCommunityActivity();
      setSelected(body.poll.viewerOptionIds);
      setChanging(false);
    } catch (caught) {
      toast.error(errorText(caught, t("voteError")));
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    setBusy(true);
    try {
      const body = await requestJson<{ poll: CommunityPollView | null }>(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}`,
        { method: "PATCH", body: JSON.stringify({ closePoll: true }) },
      );
      if (body.poll) onChange(body.poll);
      toast.success(t("closedToast"));
    } catch (caught) {
      toast.error(errorText(caught, t("closeError")));
    } finally {
      setBusy(false);
    }
  }

  const endsAt = poll.endsAt ? new Date(poll.endsAt) : null;
  const status = poll.closed
    ? t("closed")
    : endsAt
      ? t("endsOn", {
          date: format.dateTime(endsAt, { dateStyle: "medium", timeStyle: "short" }),
        })
      : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keeps clicks and keys (Space on a radio) in the poll from opening the post card around it; the controls handle their own keys.
    <div
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <LearnerCard>
        <LearnerCardContent className="grid gap-4">
          <div className="flex items-start gap-2">
            <ChartBar
              className="mt-1 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <LearnerText2 id={`${id}-question`} className="font-medium">
              {poll.question || title}
            </LearnerText2>
          </div>
          {choosing ? (
            <PollChoices
              poll={poll}
              labelledBy={`${id}-question`}
              selected={selected}
              disabled={busy}
              onSelect={(optionId) =>
                setSelected((current) =>
                  pollSelection(current, optionId, poll.multipleChoice),
                )
              }
            />
          ) : (
            <PollResults poll={poll} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {choosing ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || selected.length === 0}
                  onClick={() => void vote(selected)}
                >
                  {busy ? t("voting") : t("vote")}
                </Button>
                {changing ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setSelected(poll.viewerOptionIds);
                        setChanging(false);
                      }}
                    >
                      {t("cancel")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void vote([])}
                    >
                      {t("removeVote")}
                    </Button>
                  </>
                ) : null}
              </>
            ) : poll.canVote && voted ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setChanging(true)}
              >
                {t("changeVote")}
              </Button>
            ) : null}
            {poll.canClose ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmingClose(true)}
              >
                {t("close")}
              </Button>
            ) : null}
            <LearnerAlertDialog
              open={confirmingClose}
              onOpenChange={setConfirmingClose}
            >
              <LearnerAlertDialogContent>
                <LearnerAlertDialogHeader>
                  <LearnerAlertDialogTitle>{t("close")}</LearnerAlertDialogTitle>
                  <LearnerAlertDialogDescription>
                    {t("closeConfirm")}
                  </LearnerAlertDialogDescription>
                </LearnerAlertDialogHeader>
                <LearnerAlertDialogFooter>
                  <Button asChild variant="outline">
                    <LearnerAlertDialogCancel>{tc("cancel")}</LearnerAlertDialogCancel>
                  </Button>
                  <Button asChild>
                    <LearnerAlertDialogAction onClick={() => void close()}>
                      {t("close")}
                    </LearnerAlertDialogAction>
                  </Button>
                </LearnerAlertDialogFooter>
              </LearnerAlertDialogContent>
            </LearnerAlertDialog>
          </div>
          <LearnerCaption className="text-muted-foreground">
            {[
              t("voters", { count: poll.voters }),
              status,
              poll.resultsVisible ? null : t("resultsAfterVoting"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </LearnerCaption>
        </LearnerCardContent>
      </LearnerCard>
    </div>
  );
}

function PollChoices({
  poll,
  labelledBy,
  selected,
  disabled,
  onSelect,
}: {
  poll: CommunityPollView;
  labelledBy: string;
  selected: string[];
  disabled: boolean;
  onSelect: (optionId: string) => void;
}) {
  const t = useTranslations("community.polls");
  const id = useId();
  if (poll.multipleChoice) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: mirrors the radio group's ARIA grouping; a fieldset brings its own browser chrome.
      <div role="group" aria-labelledby={labelledBy} className="grid gap-2">
        <LearnerCaption className="text-muted-foreground">
          {t("chooseAny")}
        </LearnerCaption>
        {poll.options.map((option) => (
          <div key={option.id} className="flex items-center gap-2">
            <LearnerCheckbox
              id={`${id}-${option.id}`}
              checked={selected.includes(option.id)}
              disabled={disabled}
              onCheckedChange={() => onSelect(option.id)}
            />
            <LearnerLabel htmlFor={`${id}-${option.id}`}>{option.label}</LearnerLabel>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <LearnerCaption className="text-muted-foreground">
        {t("chooseOne")}
      </LearnerCaption>
      <LearnerRadioGroup
        aria-labelledby={labelledBy}
        className="grid gap-2"
        disabled={disabled}
        value={selected[0] ?? ""}
        onValueChange={onSelect}
      >
        {poll.options.map((option) => (
          <div key={option.id} className="flex items-center gap-2">
            <LearnerRadioGroupItem id={`${id}-${option.id}`} value={option.id} />
            <LearnerLabel htmlFor={`${id}-${option.id}`}>{option.label}</LearnerLabel>
          </div>
        ))}
      </LearnerRadioGroup>
    </div>
  );
}

function PollResults({ poll }: { poll: CommunityPollView }) {
  const t = useTranslations("community.polls");
  return (
    <ul className="grid list-none gap-2 p-0">
      {poll.options.map((option) => {
        const mine = poll.viewerOptionIds.includes(option.id);
        const percent =
          option.votes === null
            ? null
            : communityPollPercent(option.votes, poll.voters);
        return (
          <li key={option.id} className="relative overflow-hidden rounded-md border">
            {percent !== null ? (
              <div
                className="absolute inset-y-0 left-0 bg-primary/15"
                style={{ width: `${percent}%` }}
                aria-hidden="true"
              />
            ) : null}
            <div className="relative flex items-center justify-between gap-3 px-3 py-2">
              <LearnerText2 className="flex items-center gap-2">
                {mine ? (
                  <Check className="size-4 text-primary" aria-label={t("yourVote")} />
                ) : null}
                <span>{option.label}</span>
              </LearnerText2>
              {percent !== null && option.votes !== null ? (
                <LearnerText2
                  className="shrink-0 text-muted-foreground"
                  title={t("votes", { count: option.votes })}
                >
                  {t("percent", { percent })}
                </LearnerText2>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
