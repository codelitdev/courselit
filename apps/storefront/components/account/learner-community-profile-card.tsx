"use client";

import { COMMUNITY_PROFILE_FIELD_VALUE_MAX } from "@courselit/api-contract/member-profile";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import {
  type LearnerCommunityProfile,
  setLearnerCommunityProfile,
  useLearnerCommunityDirectory,
} from "@/components/communities/use-learner-community-directory";
import {
  LearnerButton as Button,
  LearnerHeader2,
  LearnerHeader3,
  LearnerInput,
  LearnerLabel,
  LearnerLink,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerSwitch,
  LearnerText2,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
} from "@/components/themed-page-builder";
import {
  communityFieldAnswersBody,
  communityFieldAnswersChanged,
  learnerCommunityProfilePath,
} from "@/lib/community-directory";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";

/** A select item can't have an empty value, so "no answer" gets its own. */
const NO_ANSWER = "__no_answer__";

/**
 * The learner's profile in the school's community: whether they show in the
 * member directory, and their answers to the owner's profile fields. Shown
 * only to active members of the community.
 */
export function LearnerCommunityProfileCard() {
  const { directory } = useLearnerCommunityDirectory();
  if (!directory?.profile) return null;
  return (
    <CommunityProfileForm
      key={directory.profile.communityId}
      communityName={directory.community.name}
      initial={directory.profile}
    />
  );
}

function CommunityProfileForm({
  communityName,
  initial,
}: {
  communityName: string;
  initial: LearnerCommunityProfile;
}) {
  const t = useTranslations("account.communityProfile");
  const errorText = useLearnerErrorMessage();
  const [profile, setProfile] = useState(initial);
  const [showInDirectory, setShowInDirectory] = useState(initial.showInDirectory);
  const [answers, setAnswers] = useState<Record<string, string>>(initial.customFields);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [savingAnswers, setSavingAnswers] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setProfile(initial);
    setShowInDirectory(initial.showInDirectory);
  }, [initial]);

  async function save(body: {
    showInDirectory?: boolean;
    customFields?: Record<string, string>;
  }): Promise<LearnerCommunityProfile> {
    const updated = await requestJson<LearnerCommunityProfile>(
      learnerCommunityProfilePath(profile.communityId),
      { method: "PATCH", body: JSON.stringify(body) },
    );
    setProfile(updated);
    setLearnerCommunityProfile(updated);
    return updated;
  }

  async function saveVisibility(next: boolean) {
    setShowInDirectory(next);
    setSavingVisibility(true);
    setError(null);
    setSaved(false);
    try {
      const updated = await save({ showInDirectory: next });
      setShowInDirectory(updated.showInDirectory);
    } catch (caught) {
      setShowInDirectory(!next);
      setError(errorText(caught, t("saveError")));
    } finally {
      setSavingVisibility(false);
    }
  }

  async function saveAnswers() {
    setSavingAnswers(true);
    setError(null);
    setSaved(false);
    try {
      const updated = await save({
        customFields: communityFieldAnswersBody(profile.fields, answers),
      });
      setAnswers(updated.customFields);
      setSaved(true);
    } catch (caught) {
      setError(errorText(caught, t("saveError")));
    } finally {
      setSavingAnswers(false);
    }
  }

  const answersChanged = communityFieldAnswersChanged(
    profile.fields,
    profile.customFields,
    answers,
  );

  return (
    <PageCard aria-labelledby="community-profile-title">
      <PageCardContent className="grid gap-5">
        <div>
          <LearnerText2 className="text-muted-foreground">{t("eyebrow")}</LearnerText2>
          <LearnerHeader2 id="community-profile-title">{t("title")}</LearnerHeader2>
          <LearnerText2 className="mt-2 text-muted-foreground">
            {t("body", { community: communityName })}
          </LearnerText2>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="grid gap-1">
            <LearnerLabel htmlFor="community-show-in-directory">
              {t("showInDirectory")}
            </LearnerLabel>
            <LearnerText2 className="text-muted-foreground">
              {t("showInDirectoryNote")}
            </LearnerText2>
          </div>
          <LearnerSwitch
            id="community-show-in-directory"
            checked={showInDirectory}
            disabled={savingVisibility}
            onCheckedChange={(value) => void saveVisibility(value === true)}
          />
        </div>
        {profile.alwaysShown && profile.directoryEnabled ? (
          <LearnerText2 className="text-muted-foreground">
            {t("alwaysShown")}
          </LearnerText2>
        ) : null}
        {!profile.directoryEnabled ? (
          <LearnerText2 className="text-muted-foreground">
            {t("directoryOff")}
          </LearnerText2>
        ) : null}

        {profile.fields.length > 0 ? (
          <form
            method="post"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void saveAnswers();
            }}
          >
            <div>
              <LearnerHeader3>{t("fieldsTitle")}</LearnerHeader3>
              <LearnerText2 className="mt-1 text-muted-foreground">
                {t("fieldsBody")}
              </LearnerText2>
            </div>
            {profile.fields.map((field) =>
              field.type === "select" ? (
                <div key={field.id} className="grid gap-2">
                  <LearnerLabel htmlFor={`community-field-${field.id}`}>
                    {field.label}
                  </LearnerLabel>
                  <LearnerSelect
                    value={answers[field.id] || NO_ANSWER}
                    disabled={savingAnswers}
                    onValueChange={(value) => {
                      setAnswers((current) => ({
                        ...current,
                        [field.id]: value === NO_ANSWER ? "" : value,
                      }));
                      setSaved(false);
                    }}
                  >
                    <LearnerSelectTrigger id={`community-field-${field.id}`}>
                      <LearnerSelectValue placeholder={t("selectPlaceholder")} />
                    </LearnerSelectTrigger>
                    <LearnerSelectContent>
                      <LearnerSelectItem value={NO_ANSWER}>
                        {t("noAnswer")}
                      </LearnerSelectItem>
                      {field.options.map((option) => (
                        <LearnerSelectItem key={option} value={option}>
                          {option}
                        </LearnerSelectItem>
                      ))}
                    </LearnerSelectContent>
                  </LearnerSelect>
                </div>
              ) : (
                <LearnerLabel key={field.id}>
                  {field.label}
                  <LearnerInput
                    value={answers[field.id] ?? ""}
                    maxLength={COMMUNITY_PROFILE_FIELD_VALUE_MAX}
                    disabled={savingAnswers}
                    onChange={(event) => {
                      const value = event.target.value;
                      setAnswers((current) => ({ ...current, [field.id]: value }));
                      setSaved(false);
                    }}
                  />
                </LearnerLabel>
              ),
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={savingAnswers || !answersChanged}>
                {savingAnswers ? t("saving") : t("save")}
              </Button>
              {saved ? (
                <LearnerText2 className="text-muted-foreground">
                  {t("saved")}
                </LearnerText2>
              ) : null}
            </div>
          </form>
        ) : null}

        {error ? (
          <LearnerText2 className="text-destructive" role="alert">
            {error}
          </LearnerText2>
        ) : null}
        {profile.directoryEnabled ? (
          <LearnerText2>
            <LearnerLink href="/dashboard/members">{t("viewDirectory")}</LearnerLink>
          </LearnerText2>
        ) : null}
      </PageCardContent>
    </PageCard>
  );
}
