"use client";

import { CheckCircle2, Circle, PartyPopper, UserRound, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader3,
  LearnerText2,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import {
  communityWelcomeView,
  type LearnerCommunityWelcome as WelcomeState,
} from "@/lib/community-welcome";
import { coalesceRequests, onCommunityActivity } from "@/lib/learner-community-activity";
import { requestJson } from "@/lib/request-json";

const PROFILE_PATH = "/dashboard/account/profile";

/**
 * What Home shows a new member: the owner's welcome message until they close
 * it, then the getting-started checklist (or, with the checklist off, a
 * reminder to fill in their profile) until they finish or dismiss it.
 */
export function LearnerCommunityWelcome({
  communityId,
  onWritePost,
}: {
  communityId: string;
  /** Opens the post composer, for the "introduce yourself" step. */
  onWritePost?: () => void;
}) {
  const t = useTranslations("community.welcome");
  const [welcome, setWelcome] = useState<WelcomeState | null>(null);
  const [saving, setSaving] = useState(false);
  const path = `/api/v1/learner/communities/${encodeURIComponent(communityId)}/welcome`;

  useEffect(() => {
    let active = true;
    const load = () =>
      void requestJson<WelcomeState>(path)
        .then((body) => {
          if (active) setWelcome(body);
        })
        .catch(() => {
          // Without it Home just has no welcome; the feed still works.
        });
    load();
    // A first post or comment ticks off a checklist step. A burst of activity
    // (several reactions in a row) reloads once.
    const reloadAfterActivity = coalesceRequests(
      () => requestJson<WelcomeState>(path),
      1_500,
    );
    const stop = onCommunityActivity(() => {
      void reloadAfterActivity()
        .then((body) => {
          if (active) setWelcome(body);
        })
        .catch(() => undefined);
    });
    return () => {
      active = false;
      stop();
    };
  }, [path]);

  async function update(body: { messageSeen?: true; checklistDismissed?: true }) {
    if (!welcome || saving) return;
    const previous = welcome;
    // Close it at once; put it back if saving fails.
    setWelcome({
      ...welcome,
      ...(body.messageSeen ? { messageSeen: true } : {}),
      ...(body.checklistDismissed ? { checklistDismissed: true } : {}),
    });
    setSaving(true);
    try {
      setWelcome(
        await requestJson<WelcomeState>(path, {
          method: "PATCH",
          body: JSON.stringify(body),
        }),
      );
    } catch {
      setWelcome(previous);
      toast.error(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  const view = communityWelcomeView(welcome);
  if (!welcome) return null;

  if (view.message) {
    return (
      <LearnerCard
        role="region"
        aria-label={t("title", { community: welcome.communityName })}
      >
        <LearnerCardContent className="grid justify-items-start gap-3">
          <div className="flex items-center gap-2">
            <PartyPopper className="size-5 shrink-0 text-primary" aria-hidden="true" />
            <LearnerHeader3>
              {t("title", { community: welcome.communityName })}
            </LearnerHeader3>
          </div>
          {view.message.map((paragraph, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs of one message, in order.
            <LearnerText2 key={index} className="whitespace-pre-line">
              {paragraph}
            </LearnerText2>
          ))}
          <LearnerButton
            type="button"
            size="sm"
            disabled={saving}
            onClick={() => void update({ messageSeen: true })}
          >
            {t("gotIt")}
          </LearnerButton>
        </LearnerCardContent>
      </LearnerCard>
    );
  }

  if (view.checklist) {
    return (
      <LearnerCard role="region" aria-label={t("checklistTitle")}>
        <LearnerCardContent className="grid gap-4">
          <div className="flex items-start gap-3">
            <div className="grid min-w-0 flex-1 gap-1">
              <LearnerHeader3>{t("checklistTitle")}</LearnerHeader3>
              <LearnerText2 className="text-muted-foreground">
                {t("checklistDescription")}{" "}
                {t("progress", {
                  done: view.checklist.done,
                  total: view.checklist.total,
                })}
              </LearnerText2>
            </div>
            <LearnerButton
              type="button"
              variant="ghost"
              size="icon"
              disabled={saving}
              aria-label={t("dismissChecklist")}
              title={t("dismiss")}
              onClick={() => void update({ checklistDismissed: true })}
            >
              <X />
            </LearnerButton>
          </div>
          <ul className="grid gap-3">
            {view.checklist.steps.map(({ step, done }) => (
              <li key={step} className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {done ? (
                  <CheckCircle2
                    className="size-5 shrink-0 text-primary"
                    aria-label={t("stepDone")}
                  />
                ) : (
                  <Circle
                    className="size-5 shrink-0 text-muted-foreground"
                    aria-label={t("stepToDo")}
                  />
                )}
                <LearnerText2
                  component="span"
                  className={
                    done
                      ? "min-w-0 flex-1 text-muted-foreground line-through"
                      : "min-w-0 flex-1"
                  }
                >
                  {t(`steps.${step}`)}
                </LearnerText2>
                {!done && step === "completeProfile" ? (
                  <LearnerButton asChild size="sm" variant="outline">
                    <Link href={PROFILE_PATH}>{t("editProfile")}</Link>
                  </LearnerButton>
                ) : null}
                {!done && step === "introduceYourself" && onWritePost ? (
                  <LearnerButton
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onWritePost}
                  >
                    {t("writePost")}
                  </LearnerButton>
                ) : null}
              </li>
            ))}
          </ul>
        </LearnerCardContent>
      </LearnerCard>
    );
  }

  if (view.profileNudge) {
    return (
      <LearnerCard role="region" aria-label={t("profileTitle")}>
        <LearnerCardContent className="flex flex-wrap items-start gap-3">
          <UserRound
            className="mt-0.5 size-5 shrink-0 text-primary"
            aria-hidden="true"
          />
          <div className="grid min-w-0 flex-1 gap-1">
            <LearnerHeader3>{t("profileTitle")}</LearnerHeader3>
            <LearnerText2 className="text-muted-foreground">
              {t("profileBody")}
            </LearnerText2>
          </div>
          <div className="flex items-center gap-2">
            <LearnerButton asChild size="sm" variant="outline">
              <Link href={PROFILE_PATH}>{t("editProfile")}</Link>
            </LearnerButton>
            <LearnerButton
              type="button"
              variant="ghost"
              size="icon"
              disabled={saving}
              aria-label={t("dismissProfile")}
              title={t("dismiss")}
              onClick={() => void update({ checklistDismissed: true })}
            >
              <X />
            </LearnerButton>
          </div>
        </LearnerCardContent>
      </LearnerCard>
    );
  }

  return null;
}
