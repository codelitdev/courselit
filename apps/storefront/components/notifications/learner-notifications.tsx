"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import type { notificationPreferenceSchema } from "@courselit/api-contract";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import type { z } from "zod";
import { LearnerAccountTabs } from "@/components/account/learner-account-tabs";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  requestJson,
  useLearnerSession,
} from "@/components/communities/learner-community";
import { LearnerShell } from "@/components/layout/learner-shell";
import { EmailDeliveryCard } from "@/components/notifications/email-delivery-card";
import { PushDeviceCard } from "@/components/pwa/push-device-card";
import {
  LearnerHeader1,
  LearnerHeader2,
  LearnerSwitch,
  LearnerText2,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
} from "@/components/themed-page-builder";

type NotificationPreference = z.infer<typeof notificationPreferenceSchema>;
type PreferenceChannel = "appEnabled" | "emailEnabled";

const preferenceChannels = [
  { key: "appEnabled", label: "channelApp" },
  { key: "emailEnabled", label: "channelEmail" },
] as const satisfies ReadonlyArray<{ key: PreferenceChannel; label: string }>;

/** Message keys (`account.notifications.types.*`) for each activity. */
export const preferenceTitleKeys = {
  community_post_created: "communityPostCreated",
  community_post_liked: "communityPostLiked",
  community_comment: "communityComment",
  community_comment_liked: "communityCommentLiked",
  community_reply: "communityReply",
  community_reply_liked: "communityReplyLiked",
  community_thread_activity: "communityThreadActivity",
  community_mention: "communityMention",
  community_direct_message: "communityDirectMessage",
  community_membership_granted: "communityMembershipGranted",
  community_membership_rejected: "communityMembershipRejected",
  community_challenge_completed: "communityChallengeCompleted",
  course_section_unlocked: "courseSectionUnlocked",
} as const satisfies Record<NotificationPreference["type"], string>;

export function LearnerNotifications() {
  const t = useTranslations("account");
  const errorText = useLearnerErrorMessage();
  const { learner, checking } = useLearnerSession("/dashboard/account/notifications");
  const preferenceTitle = (type: NotificationPreference["type"]) =>
    t(`notifications.types.${preferenceTitleKeys[type]}`);
  const [preferences, setPreferences] = useState<NotificationPreference[]>([]);
  const [preferencesLoading, setPreferencesLoading] = useState(true);
  const [updatingPreferenceTypes, setUpdatingPreferenceTypes] = useState<string[]>([]);
  const preferencesRef = useRef<NotificationPreference[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);

  useEffect(() => {
    if (!learner) return;
    let active = true;
    void requestJson<{ items: NotificationPreference[] }>(
      "/api/v1/learner/notification-preferences",
    )
      .then((preferenceBody) => {
        if (!active) return;
        setPreferences(preferenceBody.items);
      })
      .catch((caught) => {
        if (active) {
          setError(errorText(caught, t("notifications.loadError")));
        }
      })
      .finally(() => {
        if (!active) return;
        setPreferencesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [learner, t]);

  async function updatePreference(
    type: NotificationPreference["type"],
    channel: PreferenceChannel,
    checked: boolean,
  ) {
    if (updatingPreferenceTypes.includes(type)) return;

    const currentPreference = preferencesRef.current.find(
      (preference) => preference.type === type,
    );
    if (!currentPreference || currentPreference[channel] === checked) return;

    const previousPreference = currentPreference;
    const nextPreference = { ...currentPreference, [channel]: checked };
    setError(null);
    setPreferences((current) =>
      current.map((preference) =>
        preference.type === type ? nextPreference : preference,
      ),
    );
    setUpdatingPreferenceTypes((current) => [...current, type]);

    try {
      const updated = await requestJson<NotificationPreference>(
        `/api/v1/learner/notification-preferences/${encodeURIComponent(type)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            appEnabled: nextPreference.appEnabled,
            emailEnabled: nextPreference.emailEnabled,
          }),
        },
      );
      setPreferences((current) =>
        current.map((preference) =>
          preference.type === updated.type ? updated : preference,
        ),
      );
    } catch (caught) {
      setPreferences((current) =>
        current.map((preference) =>
          preference.type === type ? previousPreference : preference,
        ),
      );
      setError(errorText(caught, t("notifications.saveError")));
    } finally {
      setUpdatingPreferenceTypes((current) => current.filter((item) => item !== type));
    }
  }

  if (checking) {
    return (
      <LearnerShell user={null} loading headerTitle={t("shellTitle")}>
        <main className="flex min-h-[400px] items-center justify-center p-6">
          <CourseLitLoading label={t("notifications.loading")} />
        </main>
      </LearnerShell>
    );
  }
  if (!learner) return null;

  return (
    <LearnerShell user={learner} headerTitle={t("shellTitle")}>
      <main className="grid gap-7">
        <header>
          <LearnerHeader1>{t("notifications.title")}</LearnerHeader1>
          <LearnerText2 className="mt-2 text-muted-foreground">
            {t("notifications.subtitle")}
          </LearnerText2>
        </header>
        <LearnerAccountTabs />
        {error ? (
          <LearnerText2 className="text-destructive" role="alert">
            {error}
          </LearnerText2>
        ) : null}
        <PageCard aria-labelledby="notification-preferences-title">
          <PageCardContent className="grid gap-5">
            <LearnerHeader2 id="notification-preferences-title">
              {t("notifications.general")}
            </LearnerHeader2>
            {preferencesLoading ? (
              <CourseLitLoading label={t("notifications.loadingPreferences")} />
            ) : (
              /* Three columns from small screens up; on a phone each activity
               * stacks above its switches, which show their channel names.
               * Each switch's label names its activity and channel, so the
               * column headings are only visual. */
              <div>
                <div
                  aria-hidden
                  className="notification-preferences-head border-b border-border pb-3"
                >
                  <LearnerText2 className="font-medium">
                    {t("notifications.activity")}
                  </LearnerText2>
                  {preferenceChannels.map((channel) => (
                    <LearnerText2 className="text-center font-medium" key={channel.key}>
                      {t(`notifications.${channel.label}`)}
                    </LearnerText2>
                  ))}
                </div>
                <ul>
                  {preferences.map((preference) => {
                    const isUpdating = updatingPreferenceTypes.includes(
                      preference.type,
                    );
                    return (
                      <li
                        className="notification-preferences-row border-b border-border py-3 last:border-b-0"
                        key={preference.type}
                      >
                        <LearnerText2 className="notification-preferences-activity">
                          {preferenceTitle(preference.type)}
                        </LearnerText2>
                        {preferenceChannels.map((channel) => (
                          <div
                            className="notification-preferences-cell"
                            key={`${preference.type}-${channel.key}`}
                          >
                            <LearnerSwitch
                              aria-label={t("notifications.switchLabel", {
                                channel: t(`notifications.${channel.label}`),
                                activity: preferenceTitle(preference.type),
                              })}
                              checked={preference[channel.key]}
                              disabled={isUpdating}
                              onCheckedChange={(value) =>
                                void updatePreference(
                                  preference.type,
                                  channel.key,
                                  value,
                                )
                              }
                            />
                            <LearnerText2
                              aria-hidden
                              className="notification-preferences-channel"
                            >
                              {t(`notifications.${channel.label}`)}
                            </LearnerText2>
                          </div>
                        ))}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </PageCardContent>
        </PageCard>
        <EmailDeliveryCard />
        <PushDeviceCard />
      </main>
    </LearnerShell>
  );
}
