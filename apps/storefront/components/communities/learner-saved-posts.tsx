"use client";

import { Bookmark } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import {
  type FeedPost,
  FeedPostCard,
  feedPostSchema,
  updateReactionItems,
} from "@/components/dashboard/learner-feed";
import {
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";
import { savePostRequest, savedPostsPath, withoutPost } from "@/lib/saved-posts";

const PAGE_SIZE = 20;

const savedPageSchema = z.object({
  items: z.array(feedPostSchema),
  nextCursor: z.string().nullable(),
});

/**
 * The posts the learner saved to read later, newest saved first (#1050).
 * Only they see this list; posts they can no longer open are left out.
 */
export function LearnerSavedPosts() {
  const t = useTranslations("dashboard.saved");
  const tFeed = useTranslations("dashboard.feed");
  const router = useRouter();
  const errorText = useLearnerErrorMessage();
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void requestJson<unknown>(savedPostsPath({ limit: PAGE_SIZE }))
      .then((body) => {
        const parsed = savedPageSchema.safeParse(body);
        if (!parsed.success) throw new Error(t("loadError"));
        if (!active) return;
        setPosts(parsed.data.items);
        setNextCursor(parsed.data.nextCursor);
      })
      .catch((caught) => {
        if (active) setError(errorText(caught, t("loadError")));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const body = await requestJson<unknown>(
        savedPostsPath({ limit: PAGE_SIZE, cursor: nextCursor }),
      );
      const parsed = savedPageSchema.safeParse(body);
      if (!parsed.success) throw new Error(t("loadError"));
      setPosts((current) => [
        ...current,
        ...parsed.data.items.filter(
          (item) => !current.some((post) => post.id === item.id),
        ),
      ]);
      setNextCursor(parsed.data.nextCursor);
    } catch (caught) {
      setError(errorText(caught, t("loadError")));
    } finally {
      setLoadingMore(false);
    }
  }

  async function unsave(post: FeedPost) {
    const request = savePostRequest(post.id, false);
    try {
      await requestJson(request.path, { method: request.method });
      setPosts((current) => withoutPost(current, post.id));
      toast.success(tFeed("unsavedToast"));
    } catch (caught) {
      toast.error(errorText(caught, tFeed("saveError")));
    }
  }

  async function react(post: FeedPost, emoji: string) {
    if (!post.communityId) return;
    try {
      const body = await requestJson<{ active: boolean }>(
        `/api/v1/learner/communities/${encodeURIComponent(post.communityId)}/reactions`,
        {
          method: "POST",
          body: JSON.stringify({ entityType: "post", entityId: post.id, emoji }),
        },
      );
      setPosts((current) =>
        current.map((item) =>
          item.id === post.id
            ? {
                ...item,
                reactions: updateReactionItems(
                  item.reactions ?? [],
                  emoji,
                  body.active,
                ),
              }
            : item,
        ),
      );
    } catch (caught) {
      toast.error(errorText(caught, tFeed("reactError")));
    }
  }

  function open(post: FeedPost, reply = false) {
    const spaceId = post.spaceId ?? post.space?.id;
    if (!spaceId) return;
    router.push(
      `/dashboard/s/${encodeURIComponent(spaceId)}/${encodeURIComponent(post.id)}${reply ? "?reply=1" : ""}`,
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-7">
      <header>
        <LearnerHeader1>{t("title")}</LearnerHeader1>
        <LearnerText2 className="mt-2 text-muted-foreground">
          {t("subtitle")}
        </LearnerText2>
      </header>
      {error ? (
        <LearnerText2 className="text-destructive" role="alert">
          {error}
        </LearnerText2>
      ) : null}
      {loading ? (
        <CourseLitLoading label={t("loading")} className="min-h-64" />
      ) : posts.length === 0 && !error ? (
        <LearnerCard>
          <LearnerCardContent className="grid justify-items-start gap-3">
            <Bookmark aria-hidden="true" className="size-8 text-muted-foreground" />
            <LearnerHeader2>{t("emptyTitle")}</LearnerHeader2>
            <LearnerText2 className="text-muted-foreground">
              {t("emptyBody")}
            </LearnerText2>
          </LearnerCardContent>
        </LearnerCard>
      ) : (
        <section className="grid gap-6" aria-label={t("title")}>
          {posts.map((post) => (
            <FeedPostCard
              key={post.id}
              post={post}
              onReact={(emoji) => void react(post, emoji)}
              onOpen={() => open(post)}
              onReply={() => open(post, true)}
              onToggleSave={() => void unsave(post)}
              onPollChange={(poll) =>
                setPosts((current) =>
                  current.map((item) => (item.id === post.id ? { ...item, poll } : item)),
                )
              }
            />
          ))}
          {nextCursor ? (
            <LearnerButton
              type="button"
              variant="outline"
              className="justify-self-center"
              disabled={loadingMore}
              aria-label={loadingMore ? tFeed("loadingPosts") : tFeed("loadMorePosts")}
              onClick={() => void loadMore()}
            >
              {loadingMore ? (
                <CourseLitLoadingIcon size={14} />
              ) : (
                tFeed("loadMorePosts")
              )}
            </LearnerButton>
          ) : null}
        </section>
      )}
    </div>
  );
}
