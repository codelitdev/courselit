"use client";

import { PROFILE_LINKS_MAX } from "@courselit/api-contract/member-profile";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerInput,
  LearnerLabel,
  LearnerText2,
} from "@/components/themed-page-builder";
import type { ProfileLinkDraft, ProfileLinkProblem } from "@/lib/community-directory";

const PROBLEM_MESSAGE = {
  labelRequired: "linkLabelRequired",
  urlRequired: "linkUrlRequired",
  urlInvalid: "linkUrlInvalid",
} as const satisfies Record<ProfileLinkProblem, string>;

/** The links on the learner's profile: a label and an address per row. */
export function LearnerProfileLinksEditor({
  links,
  problems,
  disabled,
  onChange,
}: {
  links: ProfileLinkDraft[];
  problems: Array<ProfileLinkProblem | null>;
  disabled?: boolean;
  onChange: (links: ProfileLinkDraft[]) => void;
}) {
  const t = useTranslations("account.profile");
  const update = (index: number, patch: Partial<ProfileLinkDraft>) =>
    onChange(links.map((link, at) => (at === index ? { ...link, ...patch } : link)));

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset brings its own browser chrome.
    <div className="grid gap-3" role="group" aria-labelledby="profile-links-title">
      <LearnerText2 id="profile-links-title" className="font-medium">
        {t("links")}
      </LearnerText2>
      <LearnerText2 className="text-sm text-muted-foreground">
        {t("linksHint", { max: PROFILE_LINKS_MAX })}
      </LearnerText2>
      {links.map((link, index) => {
        const problem = problems[index] ?? null;
        return (
          // Rows have no ids; their position is what the learner edits.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <div key={index} className="grid gap-1">
            <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
              <LearnerLabel>
                {t("linkLabel")}
                <LearnerInput
                  value={link.label}
                  placeholder={t("linkLabelPlaceholder")}
                  maxLength={60}
                  disabled={disabled}
                  error={problem === "labelRequired"}
                  onChange={(event) => update(index, { label: event.target.value })}
                />
              </LearnerLabel>
              <LearnerLabel>
                {t("linkUrl")}
                <LearnerInput
                  type="url"
                  inputMode="url"
                  value={link.url}
                  placeholder={t("linkUrlPlaceholder")}
                  maxLength={500}
                  disabled={disabled}
                  error={problem === "urlRequired" || problem === "urlInvalid"}
                  onChange={(event) => update(index, { url: event.target.value })}
                />
              </LearnerLabel>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("removeLink")}
                title={t("removeLink")}
                disabled={disabled}
                onClick={() => onChange(links.filter((_, at) => at !== index))}
              >
                <Trash2 />
              </Button>
            </div>
            {problem ? (
              <LearnerText2 className="text-sm text-destructive">
                {t(PROBLEM_MESSAGE[problem])}
              </LearnerText2>
            ) : null}
          </div>
        );
      })}
      {links.length < PROFILE_LINKS_MAX ? (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => onChange([...links, { label: "", url: "" }])}
          >
            <Plus />
            {t("addLink")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
