"use client";

import type { learnerFeedSearchResultSchema } from "@courselit/api-contract";
import {
  communitySearchHighlights,
  communitySearchTerms,
} from "@courselit/api-contract/community-search";
import { MessageSquareText, Search, SearchX, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { LearnerAuthorName } from "@/components/communities/learner-author-name";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import {
  LearnerButton as Button,
  LearnerBadge,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader3,
  LearnerInput,
  LearnerLabel,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerText2,
} from "@/components/themed-page-builder";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import {
  type CommunitySearchFilters,
  communitySearchPath,
  communitySearchResultHref,
} from "@/lib/community-search";
import { requestJson } from "@/lib/request-json";

type SearchResult = z.infer<typeof learnerFeedSearchResultSchema>;
type SearchPage = { items: SearchResult[]; nextCursor: string | null };

const PAGE_SIZE = 20;
const SEARCH_DELAY_MS = 300;
/** A select item can't have an empty value, so "all" gets its own. */
const ALL = "__all__";

/** `text` with the words that match the search in bold. */
function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  return (
    <>
      {communitySearchHighlights(text, terms).map((piece, index) =>
        piece.match ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one string, in order.
          <strong key={index}>{piece.text}</strong>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one string, in order.
          <Fragment key={index}>{piece.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * Search box for the community feed: finds posts and comments in the spaces
 * the learner can open, filtered by space and author. While a search is
 * typed, its results replace the feed (`onActiveChange`). The box sits at the
 * end of a toolbar row: `controls` (the feed's sort) fill the start of the row,
 * and give way to the search's own filters while a search is active.
 */
export function LearnerFeedSearch({
  spaces,
  spaceId,
  onActiveChange,
  controls,
}: {
  spaces: Array<{ id: string; name: string }>;
  /** The space being viewed; search stays inside it. */
  spaceId: string | null;
  onActiveChange: (active: boolean) => void;
  /** Shown at the start of the row while no search is active. */
  controls?: ReactNode;
}) {
  const t = useTranslations("dashboard.feed");
  const format = useFormatter();
  const router = useRouter();
  const errorText = useLearnerErrorMessage();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<CommunitySearchFilters["sort"]>("relevance");
  const [spaceFilter, setSpaceFilter] = useState("");
  const [author, setAuthor] = useState<{ id: string; name: string } | null>(null);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Search once the learner pauses typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(input.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [input]);

  const active = query.length > 0;
  useEffect(() => onActiveChange(active), [active, onActiveChange]);

  const filters = useMemo<CommunitySearchFilters>(
    () => ({
      q: query,
      sort,
      // A space page searches only that space.
      spaceId: spaceId ?? (spaceFilter || null),
      authorId: author?.id ?? null,
    }),
    [author, query, sort, spaceFilter, spaceId],
  );
  const terms = useMemo(() => communitySearchTerms(query), [query]);
  const spaceNames = useMemo(
    () => new Map(spaces.map((space) => [space.id, space.name])),
    [spaces],
  );

  useEffect(() => {
    if (!filters.q) {
      setResults([]);
      setNextCursor(null);
      setError(null);
      return;
    }
    let current = true;
    setLoading(true);
    setError(null);
    void requestJson<SearchPage>(communitySearchPath(filters, { limit: PAGE_SIZE }))
      .then((page) => {
        if (!current) return;
        setResults(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch((caught) => {
        if (!current) return;
        setResults([]);
        setNextCursor(null);
        setError(errorText(caught, t("searchError")));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [errorText, filters, t]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await requestJson<SearchPage>(
        communitySearchPath(filters, { limit: PAGE_SIZE, cursor: nextCursor }),
      );
      setResults((existing) => [
        ...existing,
        ...page.items.filter(
          (item) => !existing.some((result) => result.id === item.id),
        ),
      ]);
      setNextCursor(page.nextCursor);
    } catch (caught) {
      setError(errorText(caught, t("searchError")));
    } finally {
      setLoadingMore(false);
    }
  }

  function clear() {
    setInput("");
    setQuery("");
    setAuthor(null);
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {active ? (
          <div className="flex flex-wrap items-end gap-3">
            {!spaceId && spaces.length > 1 ? (
              <div className="grid min-w-40 gap-2">
                <LearnerLabel htmlFor="feed-search-space">
                  {t("searchSpaceFilter")}
                </LearnerLabel>
                <LearnerSelect
                  value={spaceFilter || ALL}
                  onValueChange={(value) => setSpaceFilter(value === ALL ? "" : value)}
                >
                  <LearnerSelectTrigger id="feed-search-space">
                    <LearnerSelectValue />
                  </LearnerSelectTrigger>
                  <LearnerSelectContent>
                    <LearnerSelectItem value={ALL}>
                      {t("searchAllSpaces")}
                    </LearnerSelectItem>
                    {spaces.map((space) => (
                      <LearnerSelectItem key={space.id} value={space.id}>
                        {space.name}
                      </LearnerSelectItem>
                    ))}
                  </LearnerSelectContent>
                </LearnerSelect>
              </div>
            ) : null}
            <div className="grid min-w-40 gap-2">
              <LearnerLabel htmlFor="feed-search-sort">{t("searchSort")}</LearnerLabel>
              <LearnerSelect
                value={sort}
                onValueChange={(value) =>
                  setSort(value === "newest" ? "newest" : "relevance")
                }
              >
                <LearnerSelectTrigger id="feed-search-sort">
                  <LearnerSelectValue />
                </LearnerSelectTrigger>
                <LearnerSelectContent>
                  <LearnerSelectItem value="relevance">
                    {t("searchSortRelevance")}
                  </LearnerSelectItem>
                  <LearnerSelectItem value="newest">
                    {t("searchSortNewest")}
                  </LearnerSelectItem>
                </LearnerSelectContent>
              </LearnerSelect>
            </div>
            {author ? (
              <LearnerBadge variant="secondary" className="gap-1">
                {t("searchAuthorFilter", { name: author.name })}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  aria-label={t("searchClearAuthor")}
                  onClick={() => setAuthor(null)}
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </LearnerBadge>
            ) : null}
          </div>
        ) : (
          (controls ?? <span />)
        )}
        <div className="flex w-full items-center gap-1 sm:max-w-72">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <LearnerInput
              type="search"
              className="pl-9 [&::-webkit-search-cancel-button]:appearance-none"
              value={input}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchLabel")}
              maxLength={200}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") setQuery(input.trim());
                if (event.key === "Escape") clear();
              }}
            />
          </div>
          {input ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("searchClear")}
              onClick={clear}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {active ? (
        <section className="grid gap-4" aria-label={t("searchResultsLabel")}>
          {error ? (
            <LearnerText2 className="text-destructive" role="alert">
              {error}
            </LearnerText2>
          ) : null}
          {loading ? (
            <CourseLitLoading label={t("searching")} className="min-h-32" />
          ) : results.length === 0 && !error ? (
            <LearnerCard>
              <LearnerCardContent className="grid justify-items-start gap-3">
                <SearchX className="size-8 text-muted-foreground" aria-hidden="true" />
                <LearnerHeader3>{t("searchEmptyTitle")}</LearnerHeader3>
                <LearnerText2 className="text-muted-foreground">
                  {t("searchEmptyBody")}
                </LearnerText2>
              </LearnerCardContent>
            </LearnerCard>
          ) : (
            results.map((result) => {
              const href = communitySearchResultHref(result);
              const authorName = result.author?.name || t("learnerFallbackName");
              const commenter = result.match.commentAuthor;
              // "More from" follows whoever wrote the matching text.
              const writer =
                result.match.kind === "comment"
                  ? {
                      profileId: commenter?.profileId,
                      name: commenter?.name || t("learnerFallbackName"),
                    }
                  : { profileId: result.author?.profileId, name: authorName };
              const spaceName =
                result.space?.name ??
                spaceNames.get(result.spaceId ?? "") ??
                t("spaceFallbackName");
              const date = format.dateTime(new Date(result.match.createdAt), {
                month: "short",
                day: "numeric",
                year: "numeric",
              });
              const open = () => {
                if (href) router.push(href);
              };
              return (
                <LearnerCard
                  key={result.id}
                  className="cursor-pointer transition-colors hover:bg-muted/20"
                  role="link"
                  tabIndex={0}
                  onClick={open}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") open();
                  }}
                >
                  <LearnerCardContent className="grid gap-3">
                    <LearnerText2 className="text-sm text-muted-foreground">
                      {`${spaceName} · ${date}`}
                    </LearnerText2>
                    <LearnerHeader3>
                      <Highlighted text={result.title} terms={terms} />
                    </LearnerHeader3>
                    {result.match.kind === "comment" ? (
                      <LearnerText2 className="flex items-center gap-2 text-sm text-muted-foreground">
                        <MessageSquareText
                          className="size-4 shrink-0"
                          aria-hidden="true"
                        />
                        {t("searchCommented", {
                          name: commenter?.name || t("learnerFallbackName"),
                        })}
                      </LearnerText2>
                    ) : null}
                    {result.match.snippet ? (
                      <LearnerText2 className="leading-7">
                        <Highlighted text={result.match.snippet} terms={terms} />
                      </LearnerText2>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <LearnerText2 className="text-sm">
                        <LearnerAuthorName profileId={result.author?.profileId}>
                          {authorName}
                        </LearnerAuthorName>
                      </LearnerText2>
                      {writer.profileId && author?.id !== writer.profileId ? (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="px-0"
                          onClick={(event) => {
                            event.stopPropagation();
                            setAuthor({ id: writer.profileId!, name: writer.name });
                          }}
                        >
                          {t("searchMoreFromAuthor", { name: writer.name })}
                        </Button>
                      ) : null}
                    </div>
                  </LearnerCardContent>
                </LearnerCard>
              );
            })
          )}
          {!loading && nextCursor ? (
            <Button
              type="button"
              variant="outline"
              className="justify-self-center"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? <CourseLitLoadingIcon size={14} /> : t("searchLoadMore")}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
