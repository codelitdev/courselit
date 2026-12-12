"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import type { ProfileLink } from "@courselit/api-contract";
import {
  PROFILE_HEADLINE_MAX,
  PROFILE_LOCATION_MAX,
} from "@courselit/api-contract/member-profile";
import {
  LEARNER_AVATAR_MAX_BYTES,
  LEARNER_AVATAR_MIME_TYPES,
} from "@courselit/api-contract/learner-avatar";
import { ImageUploadDialog, type SelectedImage } from "@frontlit/media-uploader";
import { Camera, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { LearnerAccountTabs } from "@/components/account/learner-account-tabs";
import { LearnerCommunityProfileCard } from "@/components/account/learner-community-profile-card";
import { LearnerProfileLinksEditor } from "@/components/account/learner-profile-links-editor";
import { LearnerDataPrivacy } from "@/components/account/learner-data-privacy";
import { useMediaUploaderLabels } from "@/components/frontlit-labels";
import {
  requestJson,
  useLearnerSession,
} from "@/components/communities/learner-community";
import { LearnerShell } from "@/components/layout/learner-shell";
import {
  LearnerButton as Button,
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerSwitch,
  LearnerHeader1,
  LearnerHeader2,
  LearnerInput,
  LearnerLabel,
  LearnerText2,
  LearnerTextarea,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
} from "@/components/themed-page-builder";
import {
  type ProfileLinkDraft,
  type ProfileLinkProblem,
  sameProfileLinks,
  validateProfileLinks,
} from "@/lib/community-directory";
import {
  type LearnerAvatarMedia,
  useLearnerProfileMediaUploader,
} from "@/lib/profile-media-uploader";

type LearnerProfile = {
  name: string;
  avatarMediaId: string | null;
  image: string | null;
  bio: string;
  headline: string;
  location: string;
  links: ProfileLink[];
  emailUpdatesEnabled: boolean;
};

const PROFILE_PHOTO_ACCEPTED_TYPES = [...LEARNER_AVATAR_MIME_TYPES];

function initialsFor(profile: LearnerProfile, email: string) {
  const source = profile.name.trim() || email;
  return source.slice(0, 1).toUpperCase() || "L";
}

export default function AccountPage() {
  const t = useTranslations("account");
  const errorText = useLearnerErrorMessage();
  const mediaUploaderLabels = useMediaUploaderLabels();
  const { learner, checking } = useLearnerSession("/dashboard/account/profile");
  const [name, setName] = useState("");
  const [bio, setBio] = useState("");
  const [headline, setHeadline] = useState("");
  const [location, setLocation] = useState("");
  const [links, setLinks] = useState<ProfileLinkDraft[]>([]);
  const [linkProblems, setLinkProblems] = useState<Array<ProfileLinkProblem | null>>([]);
  const [avatarMediaId, setAvatarMediaId] = useState<string | null>(null);
  const [avatarSrc, setAvatarSrc] = useState<string | null>(null);
  const [profile, setProfile] = useState<LearnerProfile | null>(null);
  const [photoDialogOpen, setPhotoDialogOpen] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);
  const [emailUpdatesEnabled, setEmailUpdatesEnabled] = useState(false);
  const [savingEmailPreference, setSavingEmailPreference] = useState(false);
  const [emailPreferenceError, setEmailPreferenceError] = useState<string | null>(null);
  const mediaAdapters = useLearnerProfileMediaUploader();

  useEffect(() => {
    if (!learner) return;
    setName(learner.name);
    setBio(learner.bio);
    setHeadline(learner.headline ?? "");
    setLocation(learner.location ?? "");
    setLinks(learner.links ?? []);
    setLinkProblems([]);
    setAvatarMediaId(learner.avatarMediaId);
    setAvatarSrc(learner.image);
    setEmailUpdatesEnabled(learner.emailUpdatesEnabled);
    setProfile({
      name: learner.name,
      avatarMediaId: learner.avatarMediaId,
      image: learner.image,
      bio: learner.bio,
      headline: learner.headline ?? "",
      location: learner.location ?? "",
      links: learner.links ?? [],
      emailUpdatesEnabled: learner.emailUpdatesEnabled,
    });
    setNameError(null);
    setEmailPreferenceError(null);
    setProfileSaved(false);
  }, [learner]);

  async function savePhoto(
    nextAvatarMediaId: string | null,
    nextAvatarSrc: string | null,
    previous: { avatarMediaId: string | null; image: string | null },
  ) {
    const nextName = name.trim();
    if (!nextName) {
      setPhotoError(t("profile.photoNameRequired"));
      setAvatarMediaId(previous.avatarMediaId);
      setAvatarSrc(previous.image);
      return;
    }

    setSavingPhoto(true);
    setPhotoError(null);
    try {
      const updated = await requestJson<LearnerProfile>("/api/v1/learner/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: nextName,
          avatarMediaId: nextAvatarMediaId,
          image: nextAvatarSrc,
        }),
      });
      setName(updated.name);
      setAvatarMediaId(updated.avatarMediaId);
      setAvatarSrc(updated.image);
      setBio(updated.bio);
      setProfile(updated);
    } catch (error) {
      setAvatarMediaId(previous.avatarMediaId);
      setAvatarSrc(previous.image);
      setPhotoError(errorText(error, t("profile.photoUpdateError")));
    } finally {
      setSavingPhoto(false);
    }
  }

  async function selectPhoto(selected: SelectedImage<LearnerAvatarMedia>) {
    if (!selected.media) {
      setPhotoError(t("profile.photoSelectUploaded"));
      return;
    }
    const previous = { avatarMediaId, image: avatarSrc };
    setAvatarMediaId(selected.media.id);
    setAvatarSrc(selected.media.url);
    setPhotoError(null);
    setPhotoDialogOpen(false);
    await savePhoto(selected.media.id, selected.media.url, previous);
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName) {
      setNameError(t("profile.nameRequired"));
      setProfileSaved(false);
      return;
    }

    const checkedLinks = validateProfileLinks(links);
    setLinkProblems(checkedLinks.problems);
    if (!checkedLinks.valid) {
      setNameError(t("profile.linksInvalid"));
      setProfileSaved(false);
      return;
    }

    setSavingName(true);
    setNameError(null);
    setProfileSaved(false);
    try {
      const updated = await requestJson<LearnerProfile>("/api/v1/learner/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: nextName,
          avatarMediaId,
          image: avatarSrc,
          bio,
          headline: headline.trim(),
          location: location.trim(),
          links: checkedLinks.links,
        }),
      });
      setName(updated.name);
      setAvatarMediaId(updated.avatarMediaId);
      setBio(updated.bio);
      setHeadline(updated.headline);
      setLocation(updated.location);
      setLinks(updated.links);
      setLinkProblems([]);
      setAvatarSrc(updated.image);
      setProfile(updated);
      setProfileSaved(true);
    } catch (error) {
      setNameError(errorText(error, t("profile.nameUpdateError")));
    } finally {
      setSavingName(false);
    }
  }

  async function saveEmailPreference(next: boolean) {
    const nextName = (profile?.name ?? name).trim();
    if (!nextName) {
      setEmailPreferenceError(t("profile.emailNameRequired"));
      return;
    }

    setEmailUpdatesEnabled(next);
    setSavingEmailPreference(true);
    setEmailPreferenceError(null);
    try {
      const updated = await requestJson<LearnerProfile>("/api/v1/learner/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: nextName,
          emailUpdatesEnabled: next,
          // The switch's label as the learner saw it, kept with the consent record.
          emailUpdatesWording: `${t("profile.newsletter")}. ${t("profile.newsletterNote")}`,
        }),
      });
      setEmailUpdatesEnabled(updated.emailUpdatesEnabled);
      setProfile((current) =>
        current
          ? { ...current, emailUpdatesEnabled: updated.emailUpdatesEnabled }
          : updated,
      );
    } catch (error) {
      setEmailUpdatesEnabled(!next);
      setEmailPreferenceError(errorText(error, t("profile.emailUpdateError")));
    } finally {
      setSavingEmailPreference(false);
    }
  }

  if (checking) {
    return (
      <LearnerShell user={null} loading headerTitle={t("shellTitle")}>
        <main className="flex min-h-[400px] items-center justify-center p-6">
          <CourseLitLoading label={t("profile.loading")} />
        </main>
      </LearnerShell>
    );
  }

  if (!learner) return null;

  const currentProfile = profile ?? {
    name,
    avatarMediaId,
    image: avatarSrc,
    bio,
    headline,
    location,
    links: [],
    emailUpdatesEnabled,
  };
  const hasChanges =
    currentProfile.name !== name ||
    currentProfile.avatarMediaId !== avatarMediaId ||
    currentProfile.image !== avatarSrc ||
    currentProfile.bio !== bio ||
    currentProfile.headline !== headline ||
    currentProfile.location !== location ||
    !sameProfileLinks(currentProfile.links, links);

  return (
    <LearnerShell
      user={{ ...learner, ...currentProfile }}
      headerTitle={t("shellTitle")}
    >
      <main className="grid gap-7">
        <header>
          <LearnerText2 className="text-muted-foreground">
            {t("profile.eyebrow")}
          </LearnerText2>
          <LearnerHeader1>{t("profile.title")}</LearnerHeader1>
          <LearnerText2 className="mt-2 text-muted-foreground">
            {t("profile.subtitle")}
          </LearnerText2>
        </header>
        <LearnerAccountTabs />

        <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <PageCard aria-labelledby="display-picture-title">
            <PageCardContent className="grid justify-items-center gap-5 text-center">
              <div>
                <LearnerText2 className="text-muted-foreground">
                  {t("profile.photoEyebrow")}
                </LearnerText2>
                <LearnerHeader2 id="display-picture-title">
                  {t("profile.photoTitle")}
                </LearnerHeader2>
                <LearnerText2 className="mt-2 text-muted-foreground">
                  {t("profile.photoBody")}
                </LearnerText2>
              </div>
              <LearnerAvatar className="size-28">
                {avatarSrc ? <LearnerAvatarImage src={avatarSrc} alt={name} /> : null}
                <LearnerAvatarFallback>
                  {initialsFor(currentProfile, learner.email)}
                </LearnerAvatarFallback>
              </LearnerAvatar>
              <ImageUploadDialog<LearnerAvatarMedia>
                {...mediaAdapters}
                open={photoDialogOpen}
                onOpenChange={setPhotoDialogOpen}
                title={t("profile.photoDialogTitle")}
                labels={mediaUploaderLabels}
                allowExistingMedia={false}
                acceptedTypes={PROFILE_PHOTO_ACCEPTED_TYPES}
                maxUploadBytes={LEARNER_AVATAR_MAX_BYTES}
                allowUnsplash={false}
                metadataMode="alt"
                onSelect={selectPhoto}
              >
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingPhoto}
                  onClick={() => setPhotoError(null)}
                >
                  <Camera />
                  {savingPhoto ? t("profile.saving") : t("profile.changePhoto")}
                </Button>
              </ImageUploadDialog>
              <LearnerText2 className="text-xs text-muted-foreground">
                {t("profile.photoHint", {
                  size: LEARNER_AVATAR_MAX_BYTES / (1024 * 1024),
                })}
              </LearnerText2>
              {avatarSrc ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={savingPhoto}
                  onClick={() => {
                    const previous = { avatarMediaId, image: avatarSrc };
                    setAvatarMediaId(null);
                    setAvatarSrc(null);
                    void savePhoto(null, null, previous);
                  }}
                >
                  <Trash2 />
                  {t("profile.removePhoto")}
                </Button>
              ) : null}
              {photoError ? (
                <LearnerText2 className="text-destructive">{photoError}</LearnerText2>
              ) : null}
            </PageCardContent>
          </PageCard>

          <PageCard aria-labelledby="profile-title">
            <PageCardContent className="grid gap-5">
              <div>
                <LearnerText2 className="text-muted-foreground">
                  {t("profile.detailsEyebrow")}
                </LearnerText2>
                <LearnerHeader2 id="profile-title">
                  {t("profile.detailsTitle")}
                </LearnerHeader2>
                <LearnerText2 className="mt-2 text-muted-foreground">
                  {t("profile.detailsBody")}
                </LearnerText2>
              </div>
              <form
                method="post"
                className="grid gap-4"
                onSubmit={(event) => void saveProfile(event)}
              >
                <LearnerLabel>
                  {t("profile.email")}
                  <LearnerInput readOnly value={learner.email} />
                </LearnerLabel>
                <LearnerLabel>
                  {t("profile.name")}
                  <LearnerInput
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setProfileSaved(false);
                      setNameError(null);
                    }}
                    maxLength={200}
                    autoComplete="name"
                  />
                </LearnerLabel>
                <LearnerLabel>
                  {t("profile.headline")}
                  <LearnerInput
                    value={headline}
                    placeholder={t("profile.headlinePlaceholder")}
                    onChange={(event) => {
                      setHeadline(event.target.value);
                      setProfileSaved(false);
                      setNameError(null);
                    }}
                    maxLength={PROFILE_HEADLINE_MAX}
                  />
                </LearnerLabel>
                <LearnerLabel>
                  {t("profile.location")}
                  <LearnerInput
                    value={location}
                    placeholder={t("profile.locationPlaceholder")}
                    onChange={(event) => {
                      setLocation(event.target.value);
                      setProfileSaved(false);
                      setNameError(null);
                    }}
                    maxLength={PROFILE_LOCATION_MAX}
                  />
                </LearnerLabel>
                <LearnerLabel>
                  {t("profile.bio")}
                  <LearnerTextarea
                    rows={4}
                    placeholder={t("profile.bioPlaceholder")}
                    value={bio}
                    onChange={(event) => {
                      setBio(event.target.value);
                      setProfileSaved(false);
                      setNameError(null);
                    }}
                    maxLength={2_000}
                  />
                </LearnerLabel>
                <LearnerProfileLinksEditor
                  links={links}
                  problems={linkProblems}
                  disabled={savingName}
                  onChange={(next) => {
                    setLinks(next);
                    setLinkProblems([]);
                    setProfileSaved(false);
                    setNameError(null);
                  }}
                />
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="submit" disabled={savingName || !hasChanges}>
                    {savingName ? t("profile.saving") : t("profile.saveChanges")}
                  </Button>
                  {profileSaved ? (
                    <LearnerText2 className="text-muted-foreground">
                      {t("profile.saved")}
                    </LearnerText2>
                  ) : null}
                  {nameError ? (
                    <LearnerText2 className="text-destructive">
                      {nameError}
                    </LearnerText2>
                  ) : null}
                </div>
              </form>
            </PageCardContent>
          </PageCard>
        </div>

        <LearnerCommunityProfileCard />

        <PageCard aria-labelledby="email-preferences-title">
          <PageCardContent className="grid gap-5">
            <div>
              <LearnerText2 className="text-muted-foreground">
                {t("profile.emailEyebrow")}
              </LearnerText2>
              <LearnerHeader2 id="email-preferences-title">
                {t("profile.emailTitle")}
              </LearnerHeader2>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="grid gap-1">
                <LearnerLabel htmlFor="email-updates-enabled">
                  {t("profile.newsletter")}
                </LearnerLabel>
                <LearnerText2 className="text-muted-foreground">
                  {t("profile.newsletterNote")}
                </LearnerText2>
              </div>
              <LearnerSwitch
                id="email-updates-enabled"
                checked={emailUpdatesEnabled}
                disabled={savingEmailPreference}
                onCheckedChange={(value) => void saveEmailPreference(value === true)}
              />
            </div>
            {emailPreferenceError ? (
              <LearnerText2 className="text-destructive">
                {emailPreferenceError}
              </LearnerText2>
            ) : null}
          </PageCardContent>
        </PageCard>

        <LearnerDataPrivacy
          initialDeletionRequestedAt={learner.deletionRequestedAt ?? null}
        />
      </main>
    </LearnerShell>
  );
}
