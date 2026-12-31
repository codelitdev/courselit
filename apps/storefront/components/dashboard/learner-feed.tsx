"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import type { SelectedMedia } from "@frontlit/media-uploader";
import { type TextEditorContent, TextRenderer } from "@frontlit/text-editor";
import {
  Bell,
  BellRing,
  Bookmark,
  BookmarkCheck,
  Megaphone,
  MessagesSquare,
  Pin,
  Reply,
  SmilePlus,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { z } from "zod";
import { useLearnerSession } from "@/components/communities/learner-community";
import { CommunityContentBoundary } from "@/components/communities/community-content-boundary";
import { LearnerCommunityMembershipBar } from "@/components/communities/learner-community-membership";
import {
  LearnerGamificationChip,
  LearnerGamificationHome,
} from "@/components/communities/learner-gamification";
import { withGif } from "@/components/communities/learner-gif-picker";
import { LearnerPostAttachments } from "@/components/communities/learner-post-attachments";
import {
  withVideo,
} from "@/components/communities/learner-youtube-picker";
import { LearnerPostComposerDialog } from "@/components/communities/learner-post-composer-dialog";
import { LearnerPostPoll } from "@/components/communities/learner-post-poll";
import {
  type CommunityPollView,
  type PollDraft,
  pollDraftBody,
  pollDraftProblem,
} from "@/lib/community-polls";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import {
  LearnerButton as Button,
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerBadge,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader2,
  LearnerLabel,
  LearnerLink,
  LearnerReactionPicker,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerText2,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import {
  type LearnerCommunityMedia,
  useLearnerCommunityMediaUploader,
} from "@/lib/community-media-uploader";
import { editedNote } from "@/lib/community-edited";
import { assertCommunityContentFits } from "@/lib/community-content";
import { requestJson } from "@/lib/request-json";
import { announceCommunityActivity } from "@/lib/learner-community-activity";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";
import { LearnerSpacePost } from "@/components/communities/learner-community";
import {
  LearnerLockedSpace,
  type LockedSpace,
} from "@/components/communities/learner-locked-space";
import { LearnerAuthorName } from "@/components/communities/learner-author-name";
import { LearnerFeedSearch } from "@/components/communities/learner-feed-search";
import { LearnerProducts } from "@/components/dashboard/learner-products";
import { UpcomingEvents } from "@/components/events/upcoming-events";
import { learnerHomeView } from "@/lib/learner-home";
import {
  DEFAULT_LEARNER_FEED_ORDER,
  type LearnerFeedOrder,
  learnerFeedPath,
  learnerPostPath,
} from "@/lib/learner-feed";
import { opensLinkHere } from "@/lib/followed-link";
import { IntentPrefetchLink } from "@/components/intent-prefetch-link";
import {
  COMMUNITY_FEED_SORTS,
  COMMUNITY_FEED_TOP_PERIODS,
  isCommunityFeedSort,
  isCommunityFeedTopPeriod,
} from "@courselit/api-contract/community-feed";
import {
  communityContentForReaders,
  type MentionedMember,
} from "@/lib/community-mentions";
import { savePostRequest, withSavedFlag } from "@/lib/saved-posts";
import { spaceFollowRequest, withFollowedFlag } from "@/lib/space-follow";
import { LARGE_SCREEN_QUERY, useMediaQuery } from "@/lib/use-media-query";

/** Community members can attend public events too, so the feed lists both. */
const FEED_EVENT_AUDIENCES = ["community", "public"] as const;

const FEED_PAGE_SIZE = 20;
const MAX_POST_ATTACHMENTS = 10;
const REACTION_EMOJIS = ["👍", "❤️", "😄", "🎉", "😢", "😮"] as const;

const mediaRefSchema = z.object({
  url: z.string(),
  thumbnailUrl: z.string().nullable().optional(),
  alt: z.string().optional(),
});

const spaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  logo: z.string(),
  featuredImage: mediaRefSchema.nullable(),
  whoCanPost: z.enum(["members", "admin"]),
  /** The course this space is the discussion of; null for a community space. */
  productId: z.string().nullable().optional(),
  canPost: z.boolean().optional(),
  followed: z.boolean().optional(),
});

/** A space the member's plan doesn't open: listed, never its posts (#985). */
const lockedSpaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  communityId: z.string(),
  upgradePlanIds: z.array(z.string()),
});

const actorSchema = z.object({
  id: z.string(),
  kind: z.enum(["learner", "admin"]),
  name: z.string(),
  email: z.string().nullable(),
  imageUrl: z.string().nullable(),
  /** Their profile in the community's member directory, if any. */
  profileId: z.string().optional(),
});

const reactionSchema = z.object({
  emoji: z.string(),
  count: z.number().int().nonnegative(),
  active: z.boolean(),
});

const pollSchema = z.object({
  question: z.string(),
  multipleChoice: z.boolean(),
  endsAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  closed: z.boolean(),
  options: z.array(
    z.object({ id: z.string(), label: z.string(), votes: z.number().nullable() }),
  ),
  voters: z.number(),
  viewerOptionIds: z.array(z.string()),
  resultsVisible: z.boolean(),
  canVote: z.boolean(),
  canClose: z.boolean(),
}) satisfies z.ZodType<CommunityPollView>;

export const feedPostSchema = z.object({
  id: z.string(),
  communityId: z.string().optional(),
  authorId: z.string().nullable().optional(),
  authorKind: z.enum(["learner", "admin"]).nullable().optional(),
  author: actorSchema.nullable().optional(),
  title: z.string(),
  content: z.string(),
  media: z
    .array(
      z.object({
        id: z.string(),
        type: z.enum(["image", "video", "pdf"]),
        title: z.string(),
        url: z.string(),
        thumbnailUrl: z.string().nullable(),
        fileName: z.string(),
        mimeType: z.string(),
        byteSize: z.number(),
      }),
    )
    .optional(),
  gifUrls: z.array(z.string()).optional(),
  videoUrls: z.array(z.string()).optional(),
  poll: pollSchema.nullable().optional(),
  mentions: z
    .array(z.object({ id: z.string(), name: z.string(), profileVisible: z.boolean() }))
    .optional(),
  reactions: z.array(reactionSchema).optional(),
  commentsCount: z.number().int().nonnegative().optional(),
  subscribed: z.boolean().optional(),
  /** Whether the learner saved it to read later. */
  saved: z.boolean().optional(),
  /** When the learner saved it; set in their saved list. */
  savedAt: z.string().optional(),
  pinned: z.boolean().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  editedAt: z.string().nullable().optional(),
  /** Posted by someone else since the learner's last visit. */
  isNew: z.boolean().optional(),
  /** Comments by others since the learner's last visit. */
  newCommentsCount: z.number().int().nonnegative().optional(),
  spaceId: z.string().nullable().optional(),
  space: z
    .object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      description: z.string(),
      logo: z.string(),
      featuredImage: mediaRefSchema.nullable(),
    })
    .optional(),
});

const feedResponseSchema = z.object({
  items: z.array(feedPostSchema),
  nextCursor: z.string().nullable(),
  banner: z.string().default(""),
  lastSeenAt: z.string().nullable().default(null),
});

type LearnerSpace = z.infer<typeof spaceSchema>;
export type FeedPost = z.infer<typeof feedPostSchema>;
type Reaction = z.infer<typeof reactionSchema>;
type CreatedPost = Pick<FeedPost, "id" | "title" | "content"> & {
  spaceId: string;
};

function parseContent(value: string): TextEditorContent | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { type?: unknown }).type === "doc" &&
      Array.isArray((parsed as { content?: unknown }).content)
    ) {
      return parsed as TextEditorContent;
    }
  } catch {
    // Older posts may contain plain text.
  }
  return null;
}

function contentHasText(value: string) {
  const richText = parseContent(value);
  if (!richText) return value.trim().length > 0;

  let hasText = false;
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object" || hasText) return;
    const record = node as { text?: unknown; content?: unknown };
    if (typeof record.text === "string" && record.text.trim()) {
      hasText = true;
      return;
    }
    if (Array.isArray(record.content)) {
      for (const child of record.content) visit(child);
    }
  };
  visit(richText);
  return hasText;
}

function initials(name: string) {
  const value = name.trim();
  if (!value) return "L";
  return value
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function parseDate(value?: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function PostAuthor({ post }: { post: FeedPost }) {
  const t = useTranslations("dashboard.feed");
  const name = post.author?.name || t("learnerFallbackName");
  return (
    <LearnerAvatar className="size-12">
      {post.author?.imageUrl ? (
        <LearnerAvatarImage src={post.author.imageUrl} alt={t("authorPhotoAlt", { name })} />
      ) : null}
      <LearnerAvatarFallback>{initials(name)}</LearnerAvatarFallback>
    </LearnerAvatar>
  );
}

function PostContent({
  value,
  mentions,
  className,
}: {
  value: string;
  mentions?: readonly MentionedMember[];
  className?: string;
}) {
  const theme = useSchoolThemeStyle();
  const labels = useTextEditorLabels();
  const richText = communityContentForReaders(value, mentions);
  if (richText) {
    return (
      <CommunityContentBoundary
        value={value}
        fallback={(text) => (
          <LearnerText2 className={`whitespace-pre-wrap leading-7 ${className ?? ""}`}>
            {text}
          </LearnerText2>
        )}
      >
        <TextRenderer
          json={richText}
          theme={theme}
          labels={labels}
          className={`text-base leading-7 [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-lg ${className ?? ""}`}
        />
      </CommunityContentBoundary>
    );
  }
  return (
    <LearnerText2 className={`whitespace-pre-wrap leading-7 ${className ?? ""}`}>
      {value}
    </LearnerText2>
  );
}

/**
 * A post body in the feed, cut to about eight lines so a long devlog doesn't
 * push the rest of the feed away. "Read more" opens the post (#1043).
 */
function ClampedPostContent({
  value,
  mentions,
  onReadMore,
}: {
  value: string;
  mentions?: readonly MentionedMember[];
  onReadMore: () => void;
}) {
  const t = useTranslations("dashboard.feed");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [clamped, setClamped] = useState(false);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => setClamped(body.scrollHeight > body.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    for (const child of Array.from(body.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [value]);

  return (
    <div className="grid gap-3">
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: only keeps a link's click (a mention) from also opening the post card; links handle their own keys. */}
      <div
        ref={bodyRef}
        className={`max-h-56 overflow-hidden ${
          clamped
            ? "[mask-image:linear-gradient(to_bottom,black_65%,transparent)]"
            : ""
        }`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a")) event.stopPropagation();
        }}
      >
        <PostContent value={value} mentions={mentions} />
      </div>
      {clamped ? (
        <Button
          type="button"
          variant="link"
          className="justify-self-start px-0"
          onClick={(event) => {
            event.stopPropagation();
            onReadMore();
          }}
        >
          {t("readMore")}
        </Button>
      ) : null}
    </div>
  );
}

function PostMedia({ post }: { post: FeedPost }) {
  return (
    <LearnerPostAttachments
      files={(post.media ?? []).map((media) => ({
        id: media.id,
        type: media.type,
        url: media.url,
        thumbnailUrl: media.thumbnailUrl,
        name: media.title || media.fileName,
      }))}
      gifUrls={post.gifUrls ?? []}
      videoUrls={post.videoUrls ?? []}
    />
  );
}

function reactionCount(reactions: Reaction[]) {
  return reactions.reduce((total, reaction) => total + reaction.count, 0);
}

export function updateReactionItems(reactions: Reaction[], emoji: string, active: boolean) {
  const existing = reactions.find((reaction) => reaction.emoji === emoji);
  if (!existing && active) {
    return [...reactions, { emoji, count: 1, active: true }];
  }
  if (!existing) return reactions;
  const count = existing.count + (active ? 1 : -1);
  return count > 0
    ? reactions.map((reaction) =>
        reaction.emoji === emoji ? { ...reaction, count, active } : reaction,
      )
    : reactions.filter((reaction) => reaction.emoji !== emoji);
}

function ReactionsBar({
  reactions,
  commentsCount,
  onReact,
  onReply,
  saved,
  onToggleSave,
}: {
  reactions: Reaction[];
  commentsCount: number;
  onReact: (emoji: string) => void;
  onReply: () => void;
  saved?: boolean;
  onToggleSave?: () => void;
}) {
  const t = useTranslations("dashboard.feed");
  return (
    <fieldset
      className="m-0 flex flex-wrap items-center gap-2 border-0 p-0"
      aria-label={t("reactions", { count: reactionCount(reactions) })}
    >
      {reactions
        .filter((reaction) => reaction.count > 0)
        .map((reaction) => (
          <Button
            key={reaction.emoji}
            type="button"
            size="sm"
            variant={reaction.active ? "secondary" : "outline"}
            onClick={(event) => {
              event.stopPropagation();
              onReact(reaction.emoji);
            }}
          >
            <span aria-hidden="true">{reaction.emoji}</span>
            <span>{reaction.count}</span>
          </Button>
        ))}
      <LearnerReactionPicker emojis={REACTION_EMOJIS} onReact={onReact}>
        <SmilePlus className="size-5" aria-hidden="true" />
      </LearnerReactionPicker>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={(event) => {
          event.stopPropagation();
          onReply();
        }}
        aria-label={t("replyToPost")}
      >
        <Reply className="size-5" aria-hidden="true" />
        <span>{commentsCount}</span>
      </Button>
      {onToggleSave ? (
        <Button
          type="button"
          variant={saved ? "secondary" : "ghost"}
          size="sm"
          className="ml-auto"
          aria-pressed={Boolean(saved)}
          aria-label={saved ? t("unsavePost") : t("savePost")}
          title={saved ? t("unsavePost") : t("savePost")}
          onClick={(event) => {
            event.stopPropagation();
            onToggleSave();
          }}
        >
          {saved ? (
            <BookmarkCheck className="size-5" aria-hidden="true" />
          ) : (
            <Bookmark className="size-5" aria-hidden="true" />
          )}
          <span>{saved ? t("saved") : t("save")}</span>
        </Button>
      ) : null}
    </fieldset>
  );
}

export function FeedPostCard({
  post,
  space,
  onReact,
  onOpen,
  onReply,
  onPollChange,
  onToggleSave,
}: {
  post: FeedPost;
  space?: { name: string };
  onReact: (emoji: string) => void;
  onOpen: () => void;
  onReply: () => void;
  onPollChange: (poll: CommunityPollView) => void;
  /** Saves the post to read later, or takes it off the saved list. */
  onToggleSave?: () => void;
}) {
  const t = useTranslations("dashboard.feed");
  const format = useFormatter();
  const postSpace = post.space ?? space;
  const authorName = post.author?.name || t("learnerFallbackName");
  const postedAt = parseDate(post.createdAt ?? post.updatedAt);
  const date = postedAt
    ? format.dateTime(postedAt, { month: "short", day: "numeric", year: "numeric" })
    : "";
  const editedAt = editedNote(post.editedAt) ? parseDate(post.editedAt) : null;
  const edited = editedAt
    ? {
        label: t("edited"),
        title: t("editedAt", {
          date: format.dateTime(editedAt, { dateStyle: "medium", timeStyle: "short" }),
        }),
      }
    : null;
  const spaceName = postSpace?.name ?? t("spaceFallbackName");
  const postPath = learnerPostPath(post);

  return (
    <LearnerCard
      className="cursor-pointer transition-colors hover:bg-muted/20"
      // A shortcut for the mouse. The title is the link for everyone else: a
      // card with controls in it can't be a button itself.
      onClick={onOpen}
    >
      <LearnerCardContent className="grid gap-8">
        <div className="flex items-start gap-4">
          <PostAuthor post={post} />
          <div className="min-w-0 flex-1">
            <LearnerText2 className="font-medium">
              <LearnerAuthorName profileId={post.author?.profileId}>
                {authorName}
              </LearnerAuthorName>
            </LearnerText2>
            <LearnerText2 className="text-sm text-muted-foreground">
              {date ? `${date} · ` : null}
              {edited ? (
                <>
                  <span title={edited.title}>{edited.label}</span>
                  {" · "}
                </>
              ) : null}
              {spaceName}
            </LearnerText2>
          </div>
          {post.isNew ? <LearnerBadge>{t("newPost")}</LearnerBadge> : null}
          {post.pinned ? (
            <Pin className="size-5 shrink-0" aria-label={t("pinnedPost")} />
          ) : null}
        </div>
        <div className="grid gap-7">
          <LearnerHeader2>
            {postPath ? (
              <IntentPrefetchLink
                href={postPath}
                className="hover:underline"
                onClick={(event) => {
                  event.stopPropagation();
                  if (!opensLinkHere(event)) return;
                  // Like the card: a course's discussion opens it in place.
                  event.preventDefault();
                  onOpen();
                }}
              >
                {post.title}
              </IntentPrefetchLink>
            ) : (
              post.title
            )}
          </LearnerHeader2>
          <ClampedPostContent
            value={post.content}
            mentions={post.mentions}
            onReadMore={onOpen}
          />
          <PostMedia post={post} />
          {post.poll ? (
            <LearnerPostPoll
              postId={post.id}
              title={post.title}
              poll={post.poll}
              onChange={onPollChange}
            />
          ) : null}
        </div>
        <div className="grid gap-3 border-t pt-5">
          {post.newCommentsCount ? (
            <LearnerBadge variant="secondary" className="justify-self-start">
              {t("newComments", { count: post.newCommentsCount })}
            </LearnerBadge>
          ) : null}
          <ReactionsBar
            reactions={post.reactions ?? []}
            commentsCount={post.commentsCount ?? 0}
            onReact={onReact}
            onReply={onReply}
            saved={post.saved}
            onToggleSave={onToggleSave}
          />
        </div>
      </LearnerCardContent>
    </LearnerCard>
  );
}

function FeedOrderControls({
  order,
  onChange,
}: {
  order: LearnerFeedOrder;
  onChange: (order: LearnerFeedOrder) => void;
}) {
  const t = useTranslations("dashboard.feed");
  const sortLabels = {
    activity: t("sortActivity"),
    newest: t("sortNewest"),
    top: t("sortTop"),
  } as const;
  const periodLabels = {
    week: t("periodWeek"),
    month: t("periodMonth"),
    all: t("periodAll"),
  } as const;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="grid min-w-40 gap-2">
        <LearnerLabel htmlFor="feed-sort">{t("sortLabel")}</LearnerLabel>
        <LearnerSelect
          value={order.sort}
          onValueChange={(value) => {
            if (isCommunityFeedSort(value)) onChange({ ...order, sort: value });
          }}
        >
          <LearnerSelectTrigger id="feed-sort">
            <LearnerSelectValue />
          </LearnerSelectTrigger>
          <LearnerSelectContent>
            {COMMUNITY_FEED_SORTS.map((sort) => (
              <LearnerSelectItem key={sort} value={sort}>
                {sortLabels[sort]}
              </LearnerSelectItem>
            ))}
          </LearnerSelectContent>
        </LearnerSelect>
      </div>
      {order.sort === "top" ? (
        <div className="grid min-w-40 gap-2">
          <LearnerLabel htmlFor="feed-period">{t("periodLabel")}</LearnerLabel>
          <LearnerSelect
            value={order.period}
            onValueChange={(value) => {
              if (isCommunityFeedTopPeriod(value)) onChange({ ...order, period: value });
            }}
          >
            <LearnerSelectTrigger id="feed-period">
              <LearnerSelectValue />
            </LearnerSelectTrigger>
            <LearnerSelectContent>
              {COMMUNITY_FEED_TOP_PERIODS.map((period) => (
                <LearnerSelectItem key={period} value={period}>
                  {periodLabels[period]}
                </LearnerSelectItem>
              ))}
            </LearnerSelectContent>
          </LearnerSelect>
        </div>
      ) : null}
    </div>
  );
}

function FeedComposer({ onOpen }: { onOpen: () => void }) {
  const t = useTranslations("dashboard.feed");
  return (
    <LearnerCard
      className="cursor-pointer"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <LearnerCardContent>
        <LearnerText2 className="text-muted-foreground">{t("writeSomething")}</LearnerText2>
      </LearnerCardContent>
    </LearnerCard>
  );
}

function FeedAnnouncement({ banner }: { banner: string }) {
  const t = useTranslations("dashboard.feed");
  if (!contentHasText(banner)) return null;

  return (
    <LearnerCard
      role="note"
      aria-label={t("welcomeBanner")}
      className="border-primary/30 bg-primary/5"
    >
      <LearnerCardContent className="flex items-start gap-3">
        <Megaphone className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <PostContent
            value={banner}
            className="[&>h1:first-child]:!mt-0 [&>h2:first-child]:!mt-0 [&>h3:first-child]:!mt-0 [&>p:first-child]:!mt-0"
          />
        </div>
      </LearnerCardContent>
    </LearnerCard>
  );
}

/**
 * The open space's name and description, with the member's Follow toggle:
 * followers hear about the space's new posts.
 */
function SpaceFeedHeader({
  space,
  pending,
  onToggleFollow,
}: {
  space: LearnerSpace;
  pending: boolean;
  onToggleFollow: () => void;
}) {
  const t = useTranslations("dashboard.feed");
  const followed = space.followed === true;
  return (
    <LearnerCard>
      <LearnerCardContent className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid min-w-0 flex-1 gap-1">
          <LearnerHeader2 className="break-words">{space.name}</LearnerHeader2>
          {space.description ? (
            <LearnerText2 className="text-muted-foreground">{space.description}</LearnerText2>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          variant={followed ? "secondary" : "outline"}
          aria-pressed={followed}
          // A toggle keeps one name; aria-pressed says whether it's on.
          aria-label={t("followSpaceLabel", { name: space.name })}
          disabled={pending}
          onClick={onToggleFollow}
          className="shrink-0"
        >
          {followed ? (
            <BellRing className="size-4" aria-hidden="true" />
          ) : (
            <Bell className="size-4" aria-hidden="true" />
          )}
          {followed ? t("followingSpace") : t("followSpace")}
        </Button>
      </LearnerCardContent>
    </LearnerCard>
  );
}

export function LearnerFeed({
  spaceId,
  embeddedPostDetails = false,
  embeddedPostId,
  onEmbeddedPostIdChange,
}: {
  spaceId?: string;
  embeddedPostDetails?: boolean;
  embeddedPostId?: string | null;
  onEmbeddedPostIdChange?: (postId: string | null) => void;
}) {
  const router = useRouter();
  const t = useTranslations("dashboard.feed");
  const errorText = useLearnerErrorMessage();
  const requestedSpaceId = spaceId ?? null;
  const currentPath = requestedSpaceId
    ? `/dashboard/s/${encodeURIComponent(requestedSpaceId)}`
    : "/dashboard";
  const { learner } = useLearnerSession(currentPath);
  const mediaAdapters = useLearnerCommunityMediaUploader();
  const [spaces, setSpaces] = useState<LearnerSpace[]>([]);
  const [lockedSpace, setLockedSpace] = useState<LockedSpace | null>(null);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [banner, setBanner] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [internalEmbeddedPostId, setInternalEmbeddedPostId] = useState<string | null>(
    null,
  );
  const [composeSpaceId, setComposeSpaceId] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [postMedia, setPostMedia] = useState<LearnerCommunityMedia[]>([]);
  const postMediaRef = useRef<LearnerCommunityMedia[]>([]);
  const [postGifs, setPostGifs] = useState<string[]>([]);
  const [postVideos, setPostVideos] = useState<string[]>([]);
  const [postPoll, setPostPoll] = useState<PollDraft | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [followPending, setFollowPending] = useState(false);
  const [feedRevision, setFeedRevision] = useState(0);
  const [homeView, setHomeView] = useState<"feed" | "products">("feed");
  /** While a search is typed, its results replace the feed. */
  const [searching, setSearching] = useState(false);
  // Null until mounted: neither the side column nor the summary renders on the server.
  const largeScreen = useMediaQuery(LARGE_SCREEN_QUERY);
  const [order, setOrder] = useState<LearnerFeedOrder>(DEFAULT_LEARNER_FEED_ORDER);
  /**
   * The learner's previous visit to this feed, read on the first load. Later
   * loads (another order, more pages) measure "new" from it too, though the
   * visit itself is recorded as soon as the feed shows.
   */
  const visitRef = useRef<{ spaceId: string | null; since: string | null } | null>(null);

  const selectedSpaceId = useMemo(() => {
    if (!requestedSpaceId) return null;
    return spaces.some((space) => space.id === requestedSpaceId)
      ? requestedSpaceId
      : null;
  }, [requestedSpaceId, spaces]);

  const postableSpaces = useMemo(
    () =>
      spaces.filter(
        (space) =>
          (!requestedSpaceId || space.id === requestedSpaceId) &&
          (space.canPost ?? space.whoCanPost === "members"),
      ),
    [requestedSpaceId, spaces],
  );

  useEffect(() => {
    setInternalEmbeddedPostId(null);
    onEmbeddedPostIdChange?.(null);
  }, [onEmbeddedPostIdChange, requestedSpaceId]);

  useEffect(() => {
    void feedRevision;
    let active = true;
    setLoading(true);
    setError(null);
    setBanner("");
    setLockedSpace(null);
    void requestJson<{ items: unknown[]; locked?: unknown[] }>("/api/v1/learner/spaces")
      .then((body) => {
        const parsed = z.array(spaceSchema).safeParse(body.items);
        if (!parsed.success) throw new Error(t("loadSpacesError"));
        if (!active) return;
        setSpaces(parsed.data);
        const locked = z.array(lockedSpaceSchema).safeParse(body.locked ?? []);
        const requestedLocked = locked.success
          ? locked.data.find((space) => space.id === requestedSpaceId)
          : undefined;
        if (requestedLocked) {
          // Listed for the member to upgrade; its feed is never asked for.
          setLockedSpace(requestedLocked);
          return null;
        }
        if (!requestedSpaceId && learnerHomeView(parsed.data) === "products") {
          // No community to show: home is the learner's courses and downloads.
          setHomeView("products");
          return null;
        }
        setHomeView("feed");
        const validSpaceId = parsed.data.some((space) => space.id === requestedSpaceId)
          ? requestedSpaceId
          : null;
        if (requestedSpaceId && !validSpaceId) router.replace("/dashboard");
        const visit =
          visitRef.current?.spaceId === validSpaceId ? visitRef.current : null;
        return requestJson<unknown>(
          learnerFeedPath(validSpaceId, order, {
            limit: FEED_PAGE_SIZE,
            since: visit?.since,
          }),
        ).then((feed) => ({ feed, spaceId: validSpaceId, firstVisit: !visit }));
      })
      .then((loaded) => {
        if (!active || !loaded) return;
        const parsed = feedResponseSchema.safeParse(loaded.feed);
        if (!parsed.success) throw new Error(t("loadFeedError"));
        setPosts(parsed.data.items);
        setBanner(parsed.data.banner);
        setNextCursor(parsed.data.nextCursor);
        if (loaded.firstVisit) {
          visitRef.current = { spaceId: loaded.spaceId, since: parsed.data.lastSeenAt };
          void requestJson("/api/v1/learner/feed/seen", {
            method: "POST",
            body: JSON.stringify(loaded.spaceId ? { spaceId: loaded.spaceId } : {}),
          }).catch(() => {
            // Only the "new" markers depend on it; the feed still works.
          });
        }
      })
      .catch((caught) => {
        if (active) {
          setError(
            errorText(caught, t("loadFeedError")),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [feedRevision, order, requestedSpaceId, router, t]);

  useEffect(() => {
    if (!composeOpen && postableSpaces.length > 0) {
      setComposeSpaceId((current) => {
        if (current && postableSpaces.some((space) => space.id === current)) {
          return current;
        }
        if (
          selectedSpaceId &&
          postableSpaces.some((space) => space.id === selectedSpaceId)
        ) {
          return selectedSpaceId;
        }
        return postableSpaces[0]!.id;
      });
    }
  }, [composeOpen, postableSpaces, selectedSpaceId]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const body = await requestJson<unknown>(
        learnerFeedPath(selectedSpaceId, order, {
          limit: FEED_PAGE_SIZE,
          cursor: nextCursor,
          since:
            visitRef.current?.spaceId === selectedSpaceId ? visitRef.current.since : null,
        }),
      );
      const parsed = feedResponseSchema.safeParse(body);
      if (!parsed.success) throw new Error(t("loadMoreError"));
      setPosts((current) => [...current, ...parsed.data.items]);
      setBanner(parsed.data.banner);
      setNextCursor(parsed.data.nextCursor);
    } catch (caught) {
      setError(errorText(caught, t("loadMoreError")));
    } finally {
      setLoadingMore(false);
    }
  }

  async function toggleReaction(post: FeedPost, emoji: string) {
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
      announceCommunityActivity();
    } catch (caught) {
      toast.error(
        errorText(caught, t("reactError")),
      );
    }
  }

  async function toggleSave(post: FeedPost) {
    const save = !post.saved;
    const request = savePostRequest(post.id, save);
    try {
      await requestJson(request.path, { method: request.method });
      setPosts((current) => withSavedFlag(current, post.id, save));
      toast.success(save ? t("savedToast") : t("unsavedToast"));
    } catch (caught) {
      toast.error(errorText(caught, t("saveError")));
    }
  }

  async function toggleSpaceFollow(space: LearnerSpace) {
    if (followPending) return;
    const previous = space.followed === true;
    const next = !previous;
    // Optimistic: show the new state now, put the old one back on failure.
    setSpaces((current) => withFollowedFlag(current, space.id, next));
    setFollowPending(true);
    const request = spaceFollowRequest(space.id, next);
    try {
      await requestJson(request.path, { method: request.method });
      toast.success(
        next
          ? t("followedSpaceToast", { name: space.name })
          : t("unfollowedSpaceToast", { name: space.name }),
      );
    } catch (caught) {
      setSpaces((current) => withFollowedFlag(current, space.id, previous));
      toast.error(errorText(caught, t("followSpaceError")));
    } finally {
      setFollowPending(false);
    }
  }

  function clearComposer() {
    setTitle("");
    setContent("");
    postMediaRef.current = [];
    setPostMedia([]);
    setPostGifs([]);
    setPostVideos([]);
    setPostPoll(null);
  }

  async function publishPost(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!composeSpaceId || !title.trim() || !contentHasText(content) || publishing)
      return;
    if (postPoll && pollDraftProblem(postPoll)) return;
    setPublishing(true);
    try {
      assertCommunityContentFits(content);
      const created = await requestJson<CreatedPost>(
        `/api/v1/learner/spaces/${encodeURIComponent(composeSpaceId)}/posts`,
        {
          method: "POST",
          body: JSON.stringify({
            title: title.trim(),
            content: content.trim(),
            mediaIds: postMediaRef.current.map((media) => media.id),
            gifUrls: postGifs,
            videoUrls: postVideos,
            ...(postPoll ? { poll: pollDraftBody(postPoll) } : {}),
          }),
        },
      );
      if (selectedSpaceId === null || selectedSpaceId === created.spaceId) {
        setFeedRevision((current) => current + 1);
      }
      announceCommunityActivity();
      clearComposer();
      setComposeOpen(false);
      toast.success(t("postPublished"));
    } catch (caught) {
      toast.error(
        errorText(caught, t("publishError")),
      );
    } finally {
      setPublishing(false);
    }
  }

  function selectPostMedia(selected: SelectedMedia<LearnerCommunityMedia>) {
    if (!selected.media) {
      toast.error(t("selectMediaFirst"));
      return;
    }
    const next = [
      ...postMediaRef.current.filter((media) => media.id !== selected.media?.id),
      selected.media,
    ];
    if (next.length > MAX_POST_ATTACHMENTS) {
      toast.error(t("attachmentLimit", { max: MAX_POST_ATTACHMENTS }));
      return;
    }
    postMediaRef.current = next;
    setPostMedia(next);
  }

  function removePostMedia(id: string) {
    const next = postMediaRef.current.filter((media) => media.id !== id);
    postMediaRef.current = next;
    setPostMedia(next);
  }

  const spaceById = new Map(spaces.map((space) => [space.id, space]));
  const selectedSpace = selectedSpaceId ? spaceById.get(selectedSpaceId) : undefined;
  const selectedEmbeddedPostId =
    embeddedPostId === undefined ? internalEmbeddedPostId : embeddedPostId;

  function selectEmbeddedPost(postId: string | null) {
    if (embeddedPostId === undefined) setInternalEmbeddedPostId(postId);
    onEmbeddedPostIdChange?.(postId);
  }

  function openPost(post: FeedPost, reply = false) {
    const targetSpaceId = post.spaceId ?? post.space?.id;
    if (!targetSpaceId) return;
    if (embeddedPostDetails && targetSpaceId === requestedSpaceId) {
      selectEmbeddedPost(post.id);
      return;
    }
    const suffix = reply ? "?reply=1" : "";
    router.push(
      `/dashboard/s/${encodeURIComponent(targetSpaceId)}/${encodeURIComponent(post.id)}${suffix}`,
    );
  }

  if (!requestedSpaceId && homeView === "products") {
    return (
      <div className="grid w-full gap-7">
        <LearnerCommunityMembershipBar />
        <LearnerProducts />
      </div>
    );
  }

  if (requestedSpaceId && lockedSpace?.id === requestedSpaceId) {
    return <LearnerLockedSpace space={lockedSpace} />;
  }

  if (embeddedPostDetails && requestedSpaceId && selectedEmbeddedPostId) {
    return (
      <div className="grid w-full gap-4">
        <LearnerSpacePost
          spaceId={requestedSpaceId}
          postId={selectedEmbeddedPostId}
          embedded
          onPostRemoved={() => {
            // Deleted, or moved to another space: drop it from this space's feed.
            setPosts((current) =>
              current.filter((post) => post.id !== selectedEmbeddedPostId),
            );
            selectEmbeddedPost(null);
          }}
          onPostUpdated={(updated) =>
            setPosts((current) =>
              current.map((post) =>
                post.id === updated.id ? { ...post, ...updated } : post,
              ),
            )
          }
        />
      </div>
    );
  }

  return (
    // On large screens the widgets (progress, challenges, events) sit in a
    // column beside the feed; below that they stay above the feed on Home.
    // The feed column is `display: contents` on small screens so `order` can
    // slot the widgets between the composer and the feed without rendering
    // them twice.
    <div className="mx-auto grid w-full max-w-4xl gap-7 lg:items-start lg:has-[>aside>*]:max-w-7xl lg:has-[>aside>*]:grid-cols-[minmax(0,1fr)_18rem] xl:has-[>aside>*]:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="contents lg:grid lg:min-w-0 lg:content-start lg:gap-7">
        <div className="order-1 grid gap-7 empty:hidden">
          {selectedSpace ? (
            <SpaceFeedHeader
              space={selectedSpace}
              pending={followPending}
              onToggleFollow={() => void toggleSpaceFollow(selectedSpace)}
            />
          ) : null}
          {requestedSpaceId ? null : (
            <LearnerCommunityMembershipBar
              onWritePost={
                postableSpaces.length > 0 ? () => setComposeOpen(true) : undefined
              }
            />
          )}
          {searching ? null : (
            <>
              {postableSpaces.length > 0 ? (
                <FeedComposer onOpen={() => setComposeOpen(true)} />
              ) : null}
              <FeedAnnouncement banner={banner} />
            </>
          )}
        </div>
        <div className="order-3 grid gap-7">
          {spaces.length > 0 ? (
            <LearnerFeedSearch
              spaces={spaces}
              spaceId={selectedSpaceId}
              onActiveChange={setSearching}
              controls={<FeedOrderControls order={order} onChange={setOrder} />}
            />
          ) : null}

          {searching ? null : error ? (
            <LearnerText2 className="text-destructive" role="alert">
              {error}
            </LearnerText2>
          ) : null}

          {searching ? null : loading ? (
            <CourseLitLoading label={t("loading")} className="min-h-64" />
          ) : (
            <section className="grid gap-6" aria-label={t("feedLabel")}>
              {posts.length === 0 ? (
                <LearnerCard>
                  <LearnerCardContent className="grid justify-items-start gap-4">
                    <MessagesSquare
                      className="size-8 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <LearnerHeader2>
                      {selectedSpace ? t("emptySpaceTitle") : t("emptyTitle")}
                    </LearnerHeader2>
                    <LearnerText2 className="text-muted-foreground">
                      {selectedSpace
                        ? t("emptySpaceBody")
                        : spaces.length
                          ? t("emptyBody")
                          : t("noSpacesBody")}
                    </LearnerText2>
                    {!spaces.length ? (
                      <LearnerLink href="/join">{t("browseSpaces")}</LearnerLink>
                    ) : null}
                  </LearnerCardContent>
                </LearnerCard>
              ) : (
                posts.map((post) => (
                  <FeedPostCard
                    key={post.id}
                    post={post}
                    space={spaceById.get(post.spaceId ?? post.space?.id ?? "")}
                    onReact={(emoji) => void toggleReaction(post, emoji)}
                    onOpen={() => openPost(post)}
                    onReply={() => openPost(post, true)}
                    onPollChange={(poll) =>
                      setPosts((current) =>
                        current.map((item) => (item.id === post.id ? { ...item, poll } : item)),
                      )
                    }
                    onToggleSave={() => void toggleSave(post)}
                  />
                ))
              )}
              {nextCursor ? (
                <Button
                  type="button"
                  variant="outline"
                  className="justify-self-center"
                  disabled={loadingMore}
                  aria-label={loadingMore ? t("loadingPosts") : t("loadMorePosts")}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? (
                    <CourseLitLoadingIcon size={14} />
                  ) : (
                    t("loadMorePosts")
                  )}
                </Button>
              ) : null}
            </section>
          )}
        </div>
      </div>
      {/* Large screens show the full widgets in the side column. Small screens
          show a compact summary instead (on Home only, and not over search
          results), so the feed starts above the fold. Only one of the two is
          mounted, so the data loads once. */}
      <aside className="order-2 hidden gap-7 lg:col-start-2 lg:row-start-1 lg:grid lg:empty:hidden">
        {largeScreen ? (
          <>
            <LearnerGamificationHome />
            <UpcomingEvents audience={FEED_EVENT_AUDIENCES} />
          </>
        ) : null}
      </aside>
      {largeScreen === false && !requestedSpaceId && !searching ? (
        <nav
          aria-label={t("summaryRegion")}
          className="order-2 grid gap-2 empty:hidden sm:flex lg:hidden"
        >
          <LearnerGamificationChip />
          <UpcomingEvents audience={FEED_EVENT_AUDIENCES} variant="chip" />
        </nav>
      ) : null}

      <LearnerPostComposerDialog
        open={composeOpen}
        // A stray tap outside or Esc closes it too, so what was written stays
        // for next time. Only Cancel and posting clear it.
        onOpenChange={setComposeOpen}
        onCancel={() => {
          clearComposer();
          setComposeOpen(false);
        }}
        learnerName={learner?.name || learner?.email || t("learnerFallbackName")}
        learnerImageUrl={learner?.image}
        destinations={postableSpaces}
        destinationId={composeSpaceId}
        destinationLabel={t("selectSpace")}
        destinationLocked={Boolean(requestedSpaceId)}
        onDestinationChange={setComposeSpaceId}
        title={title}
        onTitleChange={setTitle}
        content={content}
        onContentChange={setContent}
        media={postMedia}
        mediaAdapters={mediaAdapters}
        onMediaSelected={selectPostMedia}
        onMediaRemove={removePostMedia}
        gifUrls={postGifs}
        onGifSelect={(url) => setPostGifs((current) => withGif(current, url))}
        onGifRemove={(url) =>
          setPostGifs((current) => current.filter((item) => item !== url))
        }
        videoUrls={postVideos}
        onVideoAdd={(url) => setPostVideos((current) => withVideo(current, url))}
        onVideoRemove={(url) =>
          setPostVideos((current) => current.filter((item) => item !== url))
        }
        poll={postPoll}
        onPollChange={setPostPoll}
        canSubmit={Boolean(
          composeSpaceId &&
            title.trim() &&
            contentHasText(content) &&
            !(postPoll && pollDraftProblem(postPoll)),
        )}
        submitting={publishing}
        onSubmit={publishPost}
      />
    </div>
  );
}
