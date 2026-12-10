"use client";

import { COMMUNITY_POLL_MAX_OPTIONS } from "@courselit/api-contract/community-polls";
import { ChartBar, Plus, X } from "lucide-react";
import { useId } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerCaption,
  LearnerCard,
  LearnerCardContent,
  LearnerCheckbox,
  LearnerInput,
  LearnerLabel,
  LearnerText2,
  LearnerTooltip,
  LearnerTooltipContent,
  LearnerTooltipTrigger,
} from "@/components/themed-page-builder";
import {
  type PollDraft,
  pollDraftProblem,
  withoutPollOption,
  withPollOption,
} from "@/lib/community-polls";

/** The composer button that adds a poll to the post. */
export function LearnerPollButton({
  onClick,
  disabled = false,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations("community.polls");
  return (
    <LearnerTooltip>
      <LearnerTooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={t("add")}
          onClick={onClick}
        >
          <ChartBar className="size-5" aria-hidden="true" />
        </Button>
      </LearnerTooltipTrigger>
      <LearnerTooltipContent>{t("tooltip")}</LearnerTooltipContent>
    </LearnerTooltip>
  );
}

/** Writes the post's poll: an optional question, 2 to 10 options, the choice type and an end. */
export function LearnerPollEditor({
  draft,
  onChange,
  onRemove,
}: {
  draft: PollDraft;
  onChange: (draft: PollDraft) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("community.polls");
  const id = useId();
  const problem = pollDraftProblem(draft);
  // "Fill in 2 options" only nags once the member started on them.
  const showProblem =
    problem &&
    (problem !== "too_few_options" || draft.options.some((option) => option.trim()));
  return (
    <LearnerCard>
      <LearnerCardContent className="grid gap-4">
        <div className="flex items-center justify-between gap-2">
          <LearnerText2 className="font-medium">{t("editorLabel")}</LearnerText2>
          <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
            <X className="size-4" aria-hidden="true" /> {t("remove")}
          </Button>
        </div>
        <div className="grid gap-2">
          <LearnerLabel htmlFor={`${id}-question`}>{t("question")}</LearnerLabel>
          <LearnerInput
            id={`${id}-question`}
            value={draft.question}
            maxLength={300}
            placeholder={t("questionPlaceholder")}
            onChange={(event) => onChange({ ...draft, question: event.target.value })}
          />
        </div>
        <div className="grid gap-2">
          {draft.options.map((option, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: options are edited in place by position.
            <div key={index} className="flex items-center gap-2">
              <LearnerInput
                value={option}
                maxLength={100}
                aria-label={t("option", { number: index + 1 })}
                placeholder={t("option", { number: index + 1 })}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    options: draft.options.map((value, at) =>
                      at === index ? event.target.value : value,
                    ),
                  })
                }
              />
              {draft.options.length > 2 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("removeOption", { number: index + 1 })}
                  onClick={() => onChange(withoutPollOption(draft, index))}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          ))}
          {draft.options.length < COMMUNITY_POLL_MAX_OPTIONS ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="justify-self-start"
              onClick={() => onChange(withPollOption(draft))}
            >
              <Plus className="size-4" aria-hidden="true" /> {t("addOption")}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <LearnerCheckbox
            id={`${id}-multiple`}
            checked={draft.multipleChoice}
            onCheckedChange={(checked) =>
              onChange({ ...draft, multipleChoice: checked === true })
            }
          />
          <LearnerLabel htmlFor={`${id}-multiple`}>{t("multipleChoice")}</LearnerLabel>
        </div>
        <div className="grid gap-2 sm:max-w-xs">
          <LearnerLabel htmlFor={`${id}-ends`}>{t("endsAt")}</LearnerLabel>
          <LearnerInput
            id={`${id}-ends`}
            type="datetime-local"
            value={draft.endsAt}
            onChange={(event) => onChange({ ...draft, endsAt: event.target.value })}
          />
        </div>
        {showProblem ? (
          <LearnerCaption className="text-destructive" role="alert">
            {t(`problems.${problem}`)}
          </LearnerCaption>
        ) : null}
      </LearnerCardContent>
    </LearnerCard>
  );
}
