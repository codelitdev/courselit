"use client";

import { CheckCircle2, EyeOff, Flame, Trophy } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useLearnerCommunityDirectory } from "@/components/communities/use-learner-community-directory";
import { CourseLitLoading } from "@/components/course-lit-loader";
import {
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader3,
  LearnerLabel,
  LearnerLink,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerText2,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import { memberInitials, memberProfileHref } from "@/lib/community-directory";
import {
  type CommunityLeaderboardPeriod,
  canChangeParticipation,
  challengeParticipationRequest,
  challengeProgress,
  gamificationPath,
  gamificationSummaryLine,
  isLeaderboardPeriod,
  LEADERBOARD_HREF,
  type LeaderboardEntry,
  type LearnerChallenge,
  type LearnerGamification,
  type LearnerLeaderboard,
  leaderboardPath,
  justCompleted,
  withChallenge,
} from "@/lib/community-gamification";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { coalesceRequests, onCommunityActivity } from "@/lib/learner-community-activity";
import { requestJson } from "@/lib/request-json";

/** How long activity must pause before the points reload. */
const ACTIVITY_REFRESH_WAIT_MS = 1_500;
const activityRefreshes = new Map<string, () => Promise<LearnerGamification>>();

/**
 * One reload per community after a burst of activity: reacting to five posts
 * in a row, with Home and the header chip both listening, makes one request.
 */
function refreshAfterActivity(communityId: string) {
  let refresh = activityRefreshes.get(communityId);
  if (!refresh) {
    refresh = coalesceRequests(
      () => requestJson<LearnerGamification>(gamificationPath(communityId)),
      ACTIVITY_REFRESH_WAIT_MS,
    );
    activityRefreshes.set(communityId, refresh);
  }
  return refresh();
}

/**
 * The member's points, streak and challenges (#993), loaded once the
 * community's gamification is known to be on. `communityId` is null while
 * the community is loading or when there is none.
 */
function useLearnerGamification() {
  const { directory, loading: directoryLoading } = useLearnerCommunityDirectory();
  const communityId = directory?.community.id ?? null;
  const enabled = Boolean(directory?.profile?.gamificationEnabled);
  const [summary, setSummary] = useState<LearnerGamification | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (directoryLoading) return;
    if (!communityId || !enabled) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void requestJson<LearnerGamification>(gamificationPath(communityId))
      .then((body) => {
        if (active) setSummary(body);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [communityId, enabled, directoryLoading]);

  // Posting, commenting, reacting and voting earn points and count toward
  // challenges: reload quietly so Home reflects them without a refresh.
  useEffect(() => {
    if (!communityId || !enabled) return;
    return onCommunityActivity(() => {
      void refreshAfterActivity(communityId)
        .then(setSummary)
        .catch(() => undefined);
    });
  }, [communityId, enabled]);

  const replaceChallenge = useCallback(
    (updated: LearnerChallenge) => {
      const completedNow = justCompleted(summary?.challenges ?? [], updated);
      setSummary((current) =>
        current
          ? { ...current, challenges: withChallenge(current.challenges, updated) }
          : current,
      );
      // Completing a challenge awards its bonus: refresh the points and rank too.
      if (completedNow && communityId) {
        void requestJson<LearnerGamification>(gamificationPath(communityId))
          .then(setSummary)
          .catch(() => undefined);
      }
    },
    [communityId, summary],
  );

  return {
    communityId,
    enabled: enabled && Boolean(summary?.enabled),
    summary,
    loading: directoryLoading || loading,
    error,
    replaceChallenge,
  };
}

function MemberName({ entry }: { entry: LeaderboardEntry }) {
  const t = useTranslations("community.gamification");
  if (entry.isViewer)
    return (
      <LearnerText2 component="span" className="truncate font-medium">
        {t("you")}
      </LearnerText2>
    );
  if (!entry.member)
    return (
      <LearnerText2 component="span" className="truncate text-muted-foreground">
        {t("hiddenMember")}
      </LearnerText2>
    );
  return (
    <LearnerLink href={memberProfileHref(entry.member.id)} className="truncate">
      {entry.member.name}
    </LearnerLink>
  );
}

function LeaderboardList({ entries }: { entries: readonly LeaderboardEntry[] }) {
  const t = useTranslations("community.gamification");
  return (
    <ol className="grid gap-3">
      {entries.map((entry, index) => (
        <li
          // A hidden member has no id; rank and position keep the key stable.
          key={entry.member?.id ?? `hidden-${entry.rank}-${index}`}
          className="flex items-center gap-3"
        >
          <LearnerText2
            component="span"
            className="w-8 shrink-0 text-right font-medium tabular-nums"
            aria-label={t("rankLabel", { rank: entry.rank })}
          >
            {entry.rank}
          </LearnerText2>
          <LearnerAvatar className="size-8 shrink-0">
            {entry.member?.imageUrl ? (
              <LearnerAvatarImage src={entry.member.imageUrl} alt="" />
            ) : null}
            <LearnerAvatarFallback>
              {entry.member ? (
                memberInitials(entry.member.name)
              ) : (
                <EyeOff className="size-4" aria-hidden="true" />
              )}
            </LearnerAvatarFallback>
          </LearnerAvatar>
          <div className="flex min-w-0 flex-1">
            <MemberName entry={entry} />
          </div>
          <LearnerText2 component="span" className="shrink-0 tabular-nums">
            {t("points", { points: entry.points })}
          </LearnerText2>
        </li>
      ))}
    </ol>
  );
}

function ProgressSummary({ summary }: { summary: LearnerGamification }) {
  const t = useTranslations("community.gamification");
  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
      <div className="flex items-start gap-2">
        <Flame className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="grid gap-0.5">
          <LearnerText2 className="font-medium">
            {t("streak", { count: summary.streak.current })}
          </LearnerText2>
          <LearnerText2 className="text-muted-foreground">
            {t("streakHint", { active: String(summary.streak.activeToday) })}
          </LearnerText2>
          {summary.streak.longest > 0 ? (
            <LearnerText2 className="text-muted-foreground">
              {t("longestStreak", { count: summary.streak.longest })}
            </LearnerText2>
          ) : null}
        </div>
      </div>
      <div className="flex items-start gap-2">
        <Trophy className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="grid gap-0.5">
          <LearnerText2 className="font-medium">
            {t("pointsThisWeek", { points: summary.points.week })}
          </LearnerText2>
          <LearnerText2 className="text-muted-foreground">
            {summary.weekRank ? t("rank", { rank: summary.weekRank }) : t("noRank")}
          </LearnerText2>
          <LearnerText2 className="text-muted-foreground">
            {t("pointsTotal", { points: summary.points.allTime })}
          </LearnerText2>
        </div>
      </div>
    </div>
  );
}

function ChallengeCard({
  communityId,
  challenge,
  onChange,
}: {
  communityId: string;
  challenge: LearnerChallenge;
  onChange: (challenge: LearnerChallenge) => void;
}) {
  const t = useTranslations("community.gamification");
  const format = useFormatter();
  const errorText = useLearnerErrorMessage();
  const [saving, setSaving] = useState(false);
  const progress = challengeProgress(challenge);
  const date = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });

  async function toggle() {
    const request = challengeParticipationRequest(
      communityId,
      challenge.id,
      !challenge.joined,
    );
    setSaving(true);
    try {
      const updated = await requestJson<LearnerChallenge>(request.path, {
        method: request.method,
      });
      onChange(updated);
      toast.success(updated.joined ? t("joinedToast") : t("leftToast"));
    } catch (caught) {
      toast.error(errorText(caught, t("joinError")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-1">
          <LearnerText2 className="font-medium">{challenge.title}</LearnerText2>
          <LearnerText2 className="text-muted-foreground">
            {t("challengeGoal", {
              goal: challenge.goal,
              count: challenge.goalCount,
              space: challenge.spaceName ?? t("anySpace"),
            })}
            {" · "}
            {challenge.status === "upcoming"
              ? t("challengeStarts", { date: date(challenge.startsAt) })
              : t("challengeEnds", { date: date(challenge.endsAt) })}
          </LearnerText2>
          {challenge.description ? (
            <LearnerText2 className="whitespace-pre-line">
              {challenge.description}
            </LearnerText2>
          ) : null}
        </div>
        {progress.complete ? (
          <LearnerBadge>
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            {t("challengeCompleted")}
          </LearnerBadge>
        ) : canChangeParticipation(challenge) ? (
          <LearnerButton
            type="button"
            size="sm"
            variant={challenge.joined ? "outline" : "default"}
            disabled={saving}
            onClick={() => void toggle()}
          >
            {challenge.joined ? t("leave") : t("join")}
          </LearnerButton>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {challenge.status !== "upcoming" ? (
          <LearnerBadge variant="outline">
            {t("challengeProgress", { done: progress.done, total: progress.total })}
          </LearnerBadge>
        ) : null}
        {challenge.joined && !progress.complete ? (
          <LearnerBadge variant="secondary">{t("joined")}</LearnerBadge>
        ) : null}
        {challenge.bonusPoints > 0 ? (
          <LearnerText2 component="span" className="text-muted-foreground">
            {t("challengeBonus", { points: challenge.bonusPoints })}
          </LearnerText2>
        ) : null}
      </div>
    </li>
  );
}

function ChallengeList({
  communityId,
  challenges,
  onChange,
}: {
  communityId: string;
  challenges: readonly LearnerChallenge[];
  onChange: (challenge: LearnerChallenge) => void;
}) {
  return (
    <ul className="grid gap-4">
      {challenges.map((challenge) => (
        <ChallengeCard
          key={challenge.id}
          communityId={communityId}
          challenge={challenge}
          onChange={onChange}
        />
      ))}
    </ul>
  );
}

/**
 * Home's gamification card: the member's streak and points, this week's top
 * members and the running challenges. Nothing shows while the community has
 * gamification off.
 */
export function LearnerGamificationHome() {
  const t = useTranslations("community.gamification");
  const { communityId, enabled, summary, replaceChallenge } = useLearnerGamification();
  if (!communityId || !enabled || !summary) return null;
  return (
    <LearnerCard role="region" aria-label={t("yourProgress")}>
      <LearnerCardContent className="grid gap-5">
        <ProgressSummary summary={summary} />
        {summary.topThisWeek.length > 0 ? (
          <section className="grid gap-3" aria-label={t("topThisWeek")}>
            <LearnerHeader3>{t("topThisWeek")}</LearnerHeader3>
            <LeaderboardList entries={summary.topThisWeek} />
          </section>
        ) : null}
        {summary.challenges.length > 0 ? (
          <section className="grid gap-3" aria-label={t("challenges")}>
            <LearnerHeader3>{t("challenges")}</LearnerHeader3>
            <ChallengeList
              communityId={communityId}
              challenges={summary.challenges}
              onChange={replaceChallenge}
            />
          </section>
        ) : null}
        <LearnerButton
          asChild
          variant="outline"
          size="sm"
          className="justify-self-start"
        >
          <Link href={LEADERBOARD_HREF}>{t("seeLeaderboard")}</Link>
        </LearnerButton>
      </LearnerCardContent>
    </LearnerCard>
  );
}

/**
 * Small screens' one-line version of the progress card: this week's points
 * and rank, linking to the leaderboard. Nothing shows while gamification is
 * off or loading.
 */
export function LearnerGamificationChip() {
  const t = useTranslations("community.gamification");
  const { summary } = useLearnerGamification();
  const line = gamificationSummaryLine(summary);
  if (!line) return null;
  const points = t("points", { points: line.points });
  return (
    <LearnerButton asChild variant="outline" size="sm" className="min-w-0 flex-1 justify-start">
      <Link
        href={LEADERBOARD_HREF}
        aria-label={
          line.rank
            ? t("summaryLabel", { points: line.points, rank: line.rank })
            : t("summaryLabelNoRank", { points: line.points })
        }
      >
        <Trophy className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate">
          {line.rank ? t("summaryLine", { points, rank: line.rank }) : points}
        </span>
      </Link>
    </LearnerButton>
  );
}

/** The dashboard's Leaderboard page: progress, the board by period and challenges. */
export function LearnerLeaderboardPage() {
  const t = useTranslations("community.gamification");
  const errorText = useLearnerErrorMessage();
  const { communityId, enabled, summary, loading, error, replaceChallenge } =
    useLearnerGamification();
  const [period, setPeriod] = useState<CommunityLeaderboardPeriod>("week");
  const [board, setBoard] = useState<LearnerLeaderboard | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: errorText is a new function each render; reload only on these.
  useEffect(() => {
    if (!communityId || !enabled) return;
    let active = true;
    setBoardError(null);
    void requestJson<LearnerLeaderboard>(leaderboardPath(communityId, period))
      .then((body) => {
        if (active) setBoard(body);
      })
      .catch((caught) => {
        if (active) setBoardError(errorText(caught, t("loadError")));
      });
    return () => {
      active = false;
    };
  }, [communityId, enabled, period, t]);

  if (loading) return <CourseLitLoading label={t("loading")} />;
  if (error)
    return (
      <LearnerText2 role="alert" className="text-destructive">
        {t("loadError")}
      </LearnerText2>
    );
  if (!communityId || !enabled || !summary)
    return (
      <LearnerCard>
        <LearnerCardContent>
          <LearnerText2 className="text-muted-foreground">
            {t("unavailable")}
          </LearnerText2>
        </LearnerCardContent>
      </LearnerCard>
    );

  const values = summary.pointValues;
  return (
    <div className="mx-auto grid w-full max-w-4xl gap-7">
      <div className="grid gap-1">
        <LearnerHeader1>{t("title")}</LearnerHeader1>
        <LearnerText2 className="text-muted-foreground">{t("subtitle")}</LearnerText2>
      </div>
      <LearnerCard role="region" aria-label={t("yourProgress")}>
        <LearnerCardContent className="grid gap-4">
          <LearnerHeader3>{t("yourProgress")}</LearnerHeader3>
          <ProgressSummary summary={summary} />
        </LearnerCardContent>
      </LearnerCard>
      <LearnerCard role="region" aria-label={t("title")}>
        <LearnerCardContent className="grid gap-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="grid min-w-40 gap-2">
              <LearnerLabel htmlFor="leaderboard-period">
                {t("periodLabel")}
              </LearnerLabel>
              <LearnerSelect
                value={period}
                onValueChange={(value) => {
                  if (isLeaderboardPeriod(value)) setPeriod(value);
                }}
              >
                <LearnerSelectTrigger id="leaderboard-period">
                  <LearnerSelectValue />
                </LearnerSelectTrigger>
                <LearnerSelectContent>
                  <LearnerSelectItem value="week">{t("periodWeek")}</LearnerSelectItem>
                  <LearnerSelectItem value="month">
                    {t("periodMonth")}
                  </LearnerSelectItem>
                  <LearnerSelectItem value="all">{t("periodAll")}</LearnerSelectItem>
                </LearnerSelectContent>
              </LearnerSelect>
            </div>
            {board ? (
              <LearnerText2 className="text-muted-foreground" role="status">
                {board.viewer.rank
                  ? t("yourRank", {
                      rank: board.viewer.rank,
                      points: board.viewer.points,
                    })
                  : t("yourRankNone")}
              </LearnerText2>
            ) : null}
          </div>
          {boardError ? (
            <LearnerText2 role="alert" className="text-destructive">
              {boardError}
            </LearnerText2>
          ) : !board ? (
            <CourseLitLoading label={t("loading")} />
          ) : board.items.length === 0 ? (
            <LearnerText2 className="text-muted-foreground">{t("empty")}</LearnerText2>
          ) : (
            <LeaderboardList entries={board.items} />
          )}
          <LearnerText2 className="text-muted-foreground">
            {t("privacyNote")}
          </LearnerText2>
        </LearnerCardContent>
      </LearnerCard>
      <LearnerCard role="region" aria-label={t("challenges")}>
        <LearnerCardContent className="grid gap-4">
          <LearnerHeader3>{t("challenges")}</LearnerHeader3>
          {summary.challenges.length === 0 ? (
            <LearnerText2 className="text-muted-foreground">
              {t("noChallenges")}
            </LearnerText2>
          ) : (
            <ChallengeList
              communityId={communityId}
              challenges={summary.challenges}
              onChange={replaceChallenge}
            />
          )}
        </LearnerCardContent>
      </LearnerCard>
      <LearnerCard role="region" aria-label={t("howToEarn")}>
        <LearnerCardContent className="grid gap-2">
          <LearnerHeader3>{t("howToEarn")}</LearnerHeader3>
          <ul className="grid gap-1">
            <li>
              <LearnerText2>{t("earnPost", { points: values.post })}</LearnerText2>
            </li>
            <li>
              <LearnerText2>
                {t("earnComment", { points: values.comment })}
              </LearnerText2>
            </li>
            <li>
              <LearnerText2>
                {t("earnReaction", {
                  points: values.reactionReceived,
                  cap: summary.reactionPointsDailyCap,
                })}
              </LearnerText2>
            </li>
            <li>
              <LearnerText2>
                {t("earnPollVote", { points: values.pollVote })}
              </LearnerText2>
            </li>
            <li>
              <LearnerText2>
                {t("earnEventRsvp", { points: values.eventRsvp })}
              </LearnerText2>
            </li>
          </ul>
        </LearnerCardContent>
      </LearnerCard>
    </div>
  );
}
