"use client";

import type { communityMemberProfileSchema } from "@courselit/api-contract";
import { ArrowLeft, ExternalLink, MapPin, MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { useMemberBadgeLabel } from "@/components/communities/learner-member-directory";
import { useLearnerCommunityDirectory } from "@/components/communities/use-learner-community-directory";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  LearnerButton as Button,
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerBadge,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader2,
  LearnerLink,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  communityMemberPath,
  type DirectoryUnavailable,
  directoryUnavailableReason,
  memberBadges,
  memberInitials,
  memberPostHref,
} from "@/lib/community-directory";
import { conversationHref, conversationsPath } from "@/lib/direct-messages";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";
import { toast } from "@/components/themed-sonner";

type MemberProfile = z.infer<typeof communityMemberProfileSchema>;

/** A member's profile in the school's community directory. */
export function LearnerMemberProfile({ memberId }: { memberId: string }) {
  const t = useTranslations("community.memberProfile");
  const tDirectory = useTranslations("community.directory");
  const { directory, loading } = useLearnerCommunityDirectory();
  const communityId = directory?.community.id ?? null;
  const [profile, setProfile] = useState<MemberProfile | null>(null);
  const [unavailable, setUnavailable] = useState<DirectoryUnavailable | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!communityId) return;
    void attempt; // Retrying reloads the same profile.
    let active = true;
    setProfile(null);
    setUnavailable(null);
    void requestJson<MemberProfile>(communityMemberPath(communityId, memberId))
      .then((body) => {
        if (active) setProfile(body);
      })
      .catch((caught) => {
        if (active) setUnavailable(directoryUnavailableReason(caught));
      });
    return () => {
      active = false;
    };
  }, [communityId, memberId, attempt]);

  const back = (
    <div>
      <LearnerLink href="/dashboard/members" className="inline-flex items-center gap-1">
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("back")}
      </LearnerLink>
    </div>
  );

  if (loading) return <CourseLitLoading label={t("loading")} />;
  // Not a member, the directory is off, or the member isn't in it: the page
  // does not say which, only that the profile can't be seen.
  if (!communityId || unavailable === "off" || unavailable === "forbidden") {
    return (
      <div className="grid gap-4">
        {back}
        <LearnerCard className="mx-auto w-full max-w-md">
          <LearnerCardContent className="text-center">
            <LearnerText2 className="text-muted-foreground" role="alert">
              {t("notPublic")}
            </LearnerText2>
          </LearnerCardContent>
        </LearnerCard>
      </div>
    );
  }
  if (unavailable === "error") {
    return (
      <div className="grid gap-4">
        {back}
        <LearnerCard className="mx-auto w-full max-w-md">
          <LearnerCardContent className="grid gap-3 text-center">
            <LearnerText2 className="text-muted-foreground" role="alert">
              {t("error")}
            </LearnerText2>
            <div>
              <Button
                variant="outline"
                onClick={() => setAttempt((value) => value + 1)}
              >
                {tDirectory("retry")}
              </Button>
            </div>
          </LearnerCardContent>
        </LearnerCard>
      </div>
    );
  }
  if (!profile) return <CourseLitLoading label={t("loading")} />;
  return (
    <div className="grid gap-6">
      {back}
      <ProfileView profile={profile} />
    </div>
  );
}

function ProfileView({ profile }: { profile: MemberProfile }) {
  const t = useTranslations("community.memberProfile");
  const tDirectory = useTranslations("community.directory");
  const format = useFormatter();
  const badgeLabel = useMemberBadgeLabel();
  const badges = memberBadges(profile);
  const formatDate = (
    value: string,
    options: { year: "numeric"; month: "long" | "short"; day?: "numeric" },
  ) => format.dateTime(new Date(value), options);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="grid content-start gap-6">
        <LearnerCard>
          <LearnerCardContent className="flex flex-wrap items-start gap-5">
            <LearnerAvatar className="size-24 shrink-0">
              {profile.imageUrl ? (
                <LearnerAvatarImage
                  src={profile.imageUrl}
                  alt={tDirectory("photoAlt", { name: profile.name })}
                />
              ) : null}
              <LearnerAvatarFallback>
                {memberInitials(profile.name)}
              </LearnerAvatarFallback>
            </LearnerAvatar>
            <div className="grid min-w-0 flex-1 gap-2">
              <LearnerHeader1 className="break-words">{profile.name}</LearnerHeader1>
              {profile.headline ? (
                <LearnerText2>{profile.headline}</LearnerText2>
              ) : null}
              {profile.location ? (
                <LearnerText2 className="flex items-center gap-1 text-muted-foreground">
                  <MapPin className="size-4 shrink-0" aria-label={t("location")} />
                  {profile.location}
                </LearnerText2>
              ) : null}
              {badges.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {badges.map((badge) => (
                    <LearnerBadge key={badge} variant="secondary">
                      {badgeLabel(badge)}
                    </LearnerBadge>
                  ))}
                </div>
              ) : null}
              <LearnerText2 className="text-sm text-muted-foreground">
                {tDirectory("memberSince", {
                  date: formatDate(profile.memberSince, {
                    year: "numeric",
                    month: "long",
                  }),
                })}
              </LearnerText2>
              {profile.canMessage ? <MessageMemberButton memberId={profile.id} /> : null}
            </div>
          </LearnerCardContent>
        </LearnerCard>

        {profile.bio ? (
          <LearnerCard aria-labelledby="member-about-title">
            <LearnerCardContent className="grid gap-3">
              <LearnerHeader2 id="member-about-title">{t("about")}</LearnerHeader2>
              <LearnerText2 className="whitespace-pre-line break-words">
                {profile.bio}
              </LearnerText2>
            </LearnerCardContent>
          </LearnerCard>
        ) : null}

        <LearnerCard aria-labelledby="member-posts-title">
          <LearnerCardContent className="grid gap-3">
            <LearnerHeader2 id="member-posts-title">{t("recentPosts")}</LearnerHeader2>
            {profile.recentPosts.length === 0 ? (
              <LearnerText2 className="text-muted-foreground">
                {t("noPosts")}
              </LearnerText2>
            ) : (
              <ul className="grid gap-3">
                {profile.recentPosts.map((post) => {
                  const href = memberPostHref(post);
                  const title = post.title.trim() || t("untitledPost");
                  return (
                    <li key={post.id} className="grid gap-0.5">
                      {href ? (
                        <LearnerLink href={href} className="break-words">
                          {title}
                        </LearnerLink>
                      ) : (
                        <LearnerText2 className="break-words">{title}</LearnerText2>
                      )}
                      <LearnerText2 className="text-sm text-muted-foreground">
                        <time dateTime={post.createdAt}>
                          {formatDate(post.createdAt, {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                          })}
                        </time>
                      </LearnerText2>
                    </li>
                  );
                })}
              </ul>
            )}
          </LearnerCardContent>
        </LearnerCard>
      </div>

      <div className="grid content-start gap-6">
        {profile.links.length > 0 ? (
          <LearnerCard aria-labelledby="member-links-title">
            <LearnerCardContent className="grid gap-3">
              <LearnerHeader2 id="member-links-title">{t("links")}</LearnerHeader2>
              <ul className="grid gap-2">
                {profile.links.map((link) => (
                  <li key={`${link.label}-${link.url}`}>
                    <LearnerLink
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer nofollow ugc"
                      title={link.url}
                      className="inline-flex max-w-full items-center gap-1 break-all"
                    >
                      {link.label}
                      <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                    </LearnerLink>
                  </li>
                ))}
              </ul>
            </LearnerCardContent>
          </LearnerCard>
        ) : null}

        {profile.customFields.length > 0 ? (
          <LearnerCard aria-labelledby="member-details-title">
            <LearnerCardContent className="grid gap-3">
              <LearnerHeader2 id="member-details-title">{t("details")}</LearnerHeader2>
              <dl className="grid gap-3">
                {profile.customFields.map((field) => (
                  <div key={field.id} className="grid gap-0.5">
                    <dt>
                      <LearnerText2
                        component="span"
                        className="text-sm text-muted-foreground"
                      >
                        {field.label}
                      </LearnerText2>
                    </dt>
                    <dd>
                      <LearnerText2 component="span" className="break-words">
                        {field.value}
                      </LearnerText2>
                    </dd>
                  </div>
                ))}
              </dl>
            </LearnerCardContent>
          </LearnerCard>
        ) : null}
      </div>
    </div>
  );
}

/** Opens the direct conversation with this member (#988), starting it if new. */
function MessageMemberButton({ memberId }: { memberId: string }) {
  const t = useTranslations("community.directMessages");
  const router = useRouter();
  const errorText = useLearnerErrorMessage();
  const [opening, setOpening] = useState(false);

  async function open() {
    setOpening(true);
    try {
      const conversation = await requestJson<{ id: string }>(conversationsPath(), {
        method: "POST",
        body: JSON.stringify({ memberId }),
      });
      router.push(conversationHref(conversation.id));
    } catch (caught) {
      toast.error(errorText(caught, t("messageError")));
      setOpening(false);
    }
  }

  return (
    <div>
      <Button type="button" disabled={opening} onClick={() => void open()}>
        <MessageCircle className="size-4" aria-hidden="true" /> {t("message")}
      </Button>
    </div>
  );
}
