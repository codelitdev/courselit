"use client";

import type {
  communityDirectoryMemberSchema,
  communityDirectorySchema,
} from "@courselit/api-contract";
import { MapPin } from "lucide-react";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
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
  LearnerHeader3,
  LearnerInput,
  LearnerLabel,
  LearnerLink,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  communityDirectoryPath,
  type DirectoryUnavailable,
  directoryUnavailableReason,
  type MemberBadge,
  memberBadges,
  memberInitials,
  memberProfileHref,
} from "@/lib/community-directory";
import { requestJson } from "@/lib/request-json";

type DirectoryPage = z.infer<typeof communityDirectorySchema>;
type DirectoryMember = z.infer<typeof communityDirectoryMemberSchema>;

/** A select item can't have an empty value, so "all" gets its own. */
const ALL = "__all__";
const PAGE_SIZE = 24;
const SEARCH_DELAY_MS = 300;

/** The badge labels for a member's role and team. */
export function useMemberBadgeLabel() {
  const t = useTranslations("community.directory");
  return (badge: MemberBadge) =>
    badge === "owner"
      ? t("roleOwner")
      : badge === "moderator"
        ? t("roleModerator")
        : t("team");
}

/** The community's member directory: search, filters and member cards. */
export function LearnerMemberDirectory() {
  const t = useTranslations("community.directory");
  const { directory, loading } = useLearnerCommunityDirectory();

  if (loading) return <CourseLitLoading label={t("loading")} />;
  if (!directory) return <DirectoryNotice message={t("noCommunity")} />;
  return (
    <DirectoryBrowser
      communityId={directory.community.id}
      communityName={directory.community.name}
    />
  );
}

function DirectoryNotice({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  const t = useTranslations("community.directory");
  return (
    <LearnerCard className="mx-auto w-full max-w-md">
      <LearnerCardContent className="grid gap-3 text-center">
        <LearnerText2 className="text-muted-foreground" role="alert">
          {message}
        </LearnerText2>
        {onRetry ? (
          <div>
            <Button variant="outline" onClick={onRetry}>
              {t("retry")}
            </Button>
          </div>
        ) : null}
      </LearnerCardContent>
    </LearnerCard>
  );
}

function DirectoryBrowser({
  communityId,
  communityName,
}: {
  communityId: string;
  communityName: string;
}) {
  const t = useTranslations("community.directory");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [planId, setPlanId] = useState("");
  const [members, setMembers] = useState<DirectoryMember[]>([]);
  const [filters, setFilters] = useState<DirectoryPage["filters"] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unavailable, setUnavailable] = useState<DirectoryUnavailable | null>(null);
  const [moreError, setMoreError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Search once the learner pauses typing.
  useEffect(() => {
    const timer = window.setTimeout(
      () => setSearch(searchInput.trim()),
      SEARCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    void attempt; // Retrying reloads the same page.
    let active = true;
    setLoading(true);
    setUnavailable(null);
    setMoreError(false);
    void requestJson<DirectoryPage>(
      communityDirectoryPath(communityId, {
        search,
        spaceId,
        planId,
        limit: PAGE_SIZE,
      }),
    )
      .then((page) => {
        if (!active) return;
        setMembers(page.items);
        setNextCursor(page.nextCursor);
        setFilters(page.filters);
      })
      .catch((caught) => {
        if (active) setUnavailable(directoryUnavailableReason(caught));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [communityId, search, spaceId, planId, attempt]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await requestJson<DirectoryPage>(
        communityDirectoryPath(communityId, {
          search,
          spaceId,
          planId,
          cursor: nextCursor,
          limit: PAGE_SIZE,
        }),
      );
      setMembers((current) => [
        ...current,
        ...page.items.filter(
          (item) => !current.some((member) => member.id === item.id),
        ),
      ]);
      setNextCursor(page.nextCursor);
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  const filtered = Boolean(search || spaceId || planId);
  // A directory that is off or closed to the learner says so instead of the list.
  if (unavailable && !filters) {
    return (
      <DirectoryNotice
        message={
          unavailable === "off"
            ? t("off")
            : unavailable === "forbidden"
              ? t("forbidden")
              : t("error")
        }
        onRetry={
          unavailable === "error" ? () => setAttempt((value) => value + 1) : undefined
        }
      />
    );
  }

  return (
    <div className="grid gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <LearnerHeader1>{t("title")}</LearnerHeader1>
          <LearnerText2 className="mt-2 text-muted-foreground">
            {t("subtitle", { community: communityName })}
          </LearnerText2>
        </div>
        <LearnerText2>
          <LearnerLink href="/dashboard/account/profile">
            {t("editProfile")}
          </LearnerLink>
        </LearnerText2>
      </header>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-end">
        <LearnerLabel>
          {t("searchLabel")}
          <LearnerInput
            type="search"
            value={searchInput}
            placeholder={t("searchPlaceholder")}
            maxLength={200}
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </LearnerLabel>
        {filters && filters.spaces.length > 0 ? (
          <div className="grid gap-2">
            <LearnerLabel htmlFor="member-directory-space">
              {t("spaceFilter")}
            </LearnerLabel>
            <LearnerSelect
              value={spaceId || ALL}
              onValueChange={(value) => setSpaceId(value === ALL ? "" : value)}
            >
              <LearnerSelectTrigger id="member-directory-space">
                <LearnerSelectValue />
              </LearnerSelectTrigger>
              <LearnerSelectContent>
                <LearnerSelectItem value={ALL}>{t("allSpaces")}</LearnerSelectItem>
                {filters.spaces.map((space) => (
                  <LearnerSelectItem key={space.id} value={space.id}>
                    {space.name}
                  </LearnerSelectItem>
                ))}
              </LearnerSelectContent>
            </LearnerSelect>
          </div>
        ) : null}
        {filters && filters.plans.length > 0 ? (
          <div className="grid gap-2">
            <LearnerLabel htmlFor="member-directory-plan">
              {t("planFilter")}
            </LearnerLabel>
            <LearnerSelect
              value={planId || ALL}
              onValueChange={(value) => setPlanId(value === ALL ? "" : value)}
            >
              <LearnerSelectTrigger id="member-directory-plan">
                <LearnerSelectValue />
              </LearnerSelectTrigger>
              <LearnerSelectContent>
                <LearnerSelectItem value={ALL}>{t("allPlans")}</LearnerSelectItem>
                {filters.plans.map((plan) => (
                  <LearnerSelectItem key={plan.id} value={plan.id}>
                    {plan.name}
                  </LearnerSelectItem>
                ))}
              </LearnerSelectContent>
            </LearnerSelect>
          </div>
        ) : null}
      </div>

      {loading ? (
        <CourseLitLoading label={t("loading")} />
      ) : unavailable ? (
        <DirectoryNotice
          message={
            unavailable === "off"
              ? t("off")
              : unavailable === "forbidden"
                ? t("forbidden")
                : t("error")
          }
          onRetry={
            unavailable === "error" ? () => setAttempt((value) => value + 1) : undefined
          }
        />
      ) : members.length === 0 ? (
        <LearnerText2 className="text-muted-foreground">
          {filtered ? t("emptyFiltered") : t("empty")}
        </LearnerText2>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {members.map((member) => (
            <li key={member.id}>
              <MemberCard member={member} />
            </li>
          ))}
        </ul>
      )}

      {!loading && !unavailable && nextCursor ? (
        <div className="grid justify-items-center gap-2">
          <Button
            variant="outline"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? t("loadingMore") : t("loadMore")}
          </Button>
          {moreError ? (
            <LearnerText2 className="text-destructive" role="alert">
              {t("error")}
            </LearnerText2>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MemberCard({ member }: { member: DirectoryMember }) {
  const t = useTranslations("community.directory");
  const format = useFormatter();
  const badgeLabel = useMemberBadgeLabel();
  const badges = memberBadges(member);
  return (
    <LearnerCard className="h-full">
      <LearnerCardContent className="flex items-start gap-4">
        <LearnerAvatar className="size-12 shrink-0">
          {member.imageUrl ? (
            <LearnerAvatarImage
              src={member.imageUrl}
              alt={t("photoAlt", { name: member.name })}
            />
          ) : null}
          <LearnerAvatarFallback>{memberInitials(member.name)}</LearnerAvatarFallback>
        </LearnerAvatar>
        <div className="grid min-w-0 flex-1 gap-1">
          <LearnerHeader3>
            <LearnerLink href={memberProfileHref(member.id)} className="break-words">
              {member.name}
            </LearnerLink>
          </LearnerHeader3>
          {member.headline ? (
            <LearnerText2 className="text-sm">{member.headline}</LearnerText2>
          ) : null}
          {member.location ? (
            <LearnerText2 className="flex items-center gap-1 text-sm text-muted-foreground">
              <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
              {member.location}
            </LearnerText2>
          ) : null}
          {badges.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-1">
              {badges.map((badge) => (
                <LearnerBadge key={badge} variant="secondary">
                  {badgeLabel(badge)}
                </LearnerBadge>
              ))}
            </div>
          ) : null}
          <LearnerText2 className="text-xs text-muted-foreground">
            {t("memberSince", {
              date: format.dateTime(new Date(member.memberSince), {
                year: "numeric",
                month: "long",
              }),
            })}
          </LearnerText2>
        </div>
      </LearnerCardContent>
    </LearnerCard>
  );
}
