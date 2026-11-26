"use client";

import { formatPrice } from "@/lib/price";
import type {
  communityCommentSchema,
  communityPaymentPlanSchema,
  communityPostSchema,
  communityReactionSchema,
  communitySchema,
  learnerSchema,
} from "@courselit/api-contract";
import { MediaUploadDialog, type SelectedMedia } from "@frontlit/media-uploader";
import { type TextEditorContent, TextRenderer } from "@frontlit/text-editor";
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  EllipsisVertical,
  FileText,
  Film,
  Flag,
  Megaphone,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Reply,
  Send,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { useMediaUploaderLabels, useTextEditorLabels } from "@/components/frontlit-labels";
import { usePriceText } from "@/components/use-price-text";
import { useLearnerSessionState } from "@/components/auth/learner-session";
import { LearnerShell } from "@/components/layout/learner-shell";
import {
  LearnerAlertDialog as AlertDialog,
  LearnerAlertDialogAction as AlertDialogAction,
  LearnerAlertDialogCancel as AlertDialogCancel,
  LearnerAlertDialogContent as AlertDialogContent,
  LearnerAlertDialogDescription as AlertDialogDescription,
  LearnerAlertDialogFooter as AlertDialogFooter,
  LearnerAlertDialogHeader as AlertDialogHeader,
  LearnerAlertDialogTitle as AlertDialogTitle,
  LearnerButton as Button,
  LearnerDialog as Dialog,
  LearnerDialogContent as DialogContent,
  LearnerDialogDescription as DialogDescription,
  LearnerDialogFooter as DialogFooter,
  LearnerDialogHeader as DialogHeader,
  LearnerDialogTitle as DialogTitle,
  LearnerActionMenu,
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerCardImage,
  LearnerDropdownMenuItem,
  LearnerHeader2,
  LearnerHeader3,
  LearnerInput,
  LearnerReactionPicker,
  LearnerText2,
  LearnerTextarea,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import {
  type LearnerCommunityMedia,
  useLearnerCommunityMediaUploader,
} from "@/lib/community-media-uploader";
import { openRazorpayCheckout } from "@/lib/razorpay";
import { RequestError, requestJson } from "@/lib/request-json";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";
import {
  LearnerGifPicker,
  LearnerPostGifs,
  MAX_POST_GIFS,
  withGif,
} from "./learner-gif-picker";
import { LEARNER_ACCESS_CHANGED } from "@/lib/learner-access-events";
import { LearnerPostComposerDialog } from "./learner-post-composer-dialog";
import {
  LearnerPostVideos,
  LearnerYoutubePicker,
  MAX_POST_VIDEOS,
  withVideo,
} from "./learner-youtube-picker";
import { editedNote } from "@/lib/community-edited";
import { LearnerRichTextEditor } from "./learner-rich-text-editor";

type Learner = z.infer<typeof learnerSchema>;

/** " · Edited", with when in its tooltip, after a post's or comment's date. */
function EditedNote({ editedAt }: { editedAt: string | null | undefined }) {
  const t = useTranslations("community.editedNote");
  const format = useFormatter();
  const note = editedNote(editedAt, {
    label: t("label"),
    title: (when) =>
      t("title", {
        when: format.dateTime(when, { dateStyle: "medium", timeStyle: "short" }),
      }),
  });
  if (!note) return null;
  return (
    <>
      {" · "}
      <span title={note.title}>{note.label}</span>
    </>
  );
}
/** The day a post or comment was written, in the school's date format. */
function CreatedDate({ value }: { value: string }) {
  const format = useFormatter();
  return (
    <time dateTime={value}>
      {format.dateTime(new Date(value), {
        year: "numeric",
        month: "numeric",
        day: "numeric",
      })}
    </time>
  );
}

type Community = z.infer<typeof communitySchema>;
type CommunityPost = z.infer<typeof communityPostSchema>;
type CommunityComment = z.infer<typeof communityCommentSchema>;
type CommunityPlan = z.infer<typeof communityPaymentPlanSchema>;
type CommunityReaction = z.infer<typeof communityReactionSchema>;

type PostDraft = {
  title: string;
  content: string;
  category: string;
};

type CommunityMedia = CommunityPost["media"][number];
type CommunityMediaType = CommunityMedia["type"];

type MediaAttachment = {
  id: string;
  type: CommunityMediaType;
  title: string;
  url: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
};

const COMMUNITY_MEDIA_ACCEPTED_TYPES = ["image/*", "video/*", "application/pdf"];
const COMMUNITY_PAGE_SIZE = 10;

function communityPagePath(path: string, cursor?: string | null, category?: string) {
  const params = new URLSearchParams({ limit: String(COMMUNITY_PAGE_SIZE) });
  if (cursor) params.set("cursor", cursor);
  if (category && category !== "All") params.set("category", category);
  return `${path}?${params.toString()}`;
}

function selectedMediaType(media: LearnerCommunityMedia): CommunityMediaType {
  if (media.mimeType === "application/pdf") return "pdf";
  return media.mimeType.startsWith("video/") ? "video" : "image";
}

function selectedMediaToAttachment(
  media: LearnerCommunityMedia,
  untitled: string,
): MediaAttachment {
  return {
    id: media.id,
    type: selectedMediaType(media),
    title: media.title || media.fileName || untitled,
    url: media.url,
    thumbnailUrl: media.thumbnailUrl ?? null,
    fileName: media.fileName || untitled,
    mimeType: media.mimeType || "application/octet-stream",
    byteSize: media.byteSize ?? 0,
  };
}

function communityMediaToAttachment(media: CommunityMedia): MediaAttachment {
  return {
    id: media.id,
    type: media.type,
    title: media.title || media.fileName,
    url: media.url,
    thumbnailUrl: media.thumbnailUrl,
    fileName: media.fileName,
    mimeType: media.mimeType,
    byteSize: media.byteSize,
  };
}

function reactionCount(items: CommunityReaction[]) {
  return items.reduce((total, item) => total + item.count, 0);
}

function updateReactionItems(
  items: CommunityReaction[],
  emoji: string,
  active: boolean,
) {
  const existing = items.find((item) => item.emoji === emoji);
  if (!existing && active) {
    return [...items, { emoji, count: 1, active: true }];
  }
  if (!existing) return items;
  const count = existing.count + (active ? 1 : -1);
  return count > 0
    ? items.map((item) => (item.emoji === emoji ? { ...item, count, active } : item))
    : items.filter((item) => item.emoji !== emoji);
}

const COMMUNITY_REACTION_EMOJIS = ["👍", "❤️", "😄", "🎉", "😢", "😮"] as const;

function CommunityReactionsBar({
  reactions,
  onReact,
  onReply,
  repliesCount,
}: {
  reactions: CommunityReaction[];
  onReact: (emoji: string) => void;
  onReply?: () => void;
  repliesCount?: number;
}) {
  const t = useTranslations("community.reactions");
  const summary = t("summary", { count: reactionCount(reactions) });
  return (
    <fieldset
      className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
      title={summary}
      aria-label={summary}
    >
      {reactions
        .filter((reaction) => reaction.count > 0)
        .map((reaction) => (
          <Button
            key={reaction.emoji}
            type="button"
            size="sm"
            variant={reaction.active ? "secondary" : "outline"}
            onClick={() => onReact(reaction.emoji)}
          >
            <span aria-hidden="true">{reaction.emoji}</span>
            <span>{reaction.count}</span>
          </Button>
        ))}
      <LearnerReactionPicker emojis={COMMUNITY_REACTION_EMOJIS} onReact={onReact}>
        <SmilePlus className="size-4" aria-hidden="true" />
      </LearnerReactionPicker>
      {onReply ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onReply}
          aria-label={t("replyToPost")}
        >
          <Reply className="size-4" />
          {repliesCount !== undefined ? <span>{repliesCount}</span> : null}
        </Button>
      ) : null}
    </fieldset>
  );
}

function PostActionsMenu({
  onEdit,
  onDelete,
  onReport,
  pinned,
  onTogglePin,
}: {
  onEdit?: () => void;
  onDelete?: () => void;
  onReport?: () => void;
  pinned?: boolean;
  /** Moderators only: pin the post to the top of the feed, or unpin it. */
  onTogglePin?: () => void;
}) {
  const t = useTranslations("community.actions");
  if (!onEdit && !onDelete && !onReport && !onTogglePin) return null;

  return (
    <LearnerActionMenu
      label={t("menu")}
      menu={
        <>
          {onReport ? (
            <LearnerDropdownMenuItem onSelect={onReport}>
              <Flag className="size-4" /> {t("report")}
            </LearnerDropdownMenuItem>
          ) : null}
          {onTogglePin ? (
            <LearnerDropdownMenuItem onSelect={onTogglePin}>
              {pinned ? (
                <>
                  <PinOff className="size-4" /> {t("unpin")}
                </>
              ) : (
                <>
                  <Pin className="size-4" /> {t("pin")}
                </>
              )}
            </LearnerDropdownMenuItem>
          ) : null}
          {onEdit ? (
            <LearnerDropdownMenuItem onSelect={onEdit}>
              <Pencil className="size-4" /> {t("edit")}
            </LearnerDropdownMenuItem>
          ) : null}
          {onDelete ? (
            <LearnerDropdownMenuItem onSelect={onDelete}>
              <Trash2 className="size-4" /> {t("delete")}
            </LearnerDropdownMenuItem>
          ) : null}
        </>
      }
    >
      <EllipsisVertical className="size-5" aria-hidden="true" />
    </LearnerActionMenu>
  );
}

function isOwnedByLearner(
  content: {
    authorId: string | null;
    author: { id: string; email: string | null } | null;
  },
  learner: Learner,
) {
  if (content.authorId === learner.id || content.author?.id === learner.id) {
    return true;
  }

  return Boolean(
    content.author?.email &&
      content.author.email.trim().toLowerCase() === learner.email.trim().toLowerCase(),
  );
}

function MediaAttachments({
  items,
  onRemove,
}: {
  items: MediaAttachment[];
  onRemove?: (id: string) => void;
}) {
  const t = useTranslations("community.media");
  if (items.length === 0) return null;

  return (
    <ul className="grid list-none gap-3 p-0 sm:grid-cols-2" aria-label={t("attachedMedia")}>
      {items.map((item) => (
        <li key={item.id} className="min-w-0">
          <PageCard className="relative overflow-hidden">
            {item.type === "image" && item.url ? (
              <LearnerCardImage
                src={item.url}
                alt={item.title}
                flush
                className="block h-auto max-h-[28rem] w-full bg-muted object-contain"
              />
            ) : item.type === "video" && item.url ? (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="relative block aspect-video bg-muted hover:opacity-90"
              >
                {item.thumbnailUrl ? (
                  <LearnerCardImage
                    src={item.thumbnailUrl}
                    alt={item.title}
                    flush
                    className="size-full object-cover"
                  />
                ) : (
                  <LearnerText2 className="flex size-full items-center justify-center gap-2 text-muted-foreground">
                    <Film className="size-5" /> {t("openVideo")}
                  </LearnerText2>
                )}
              </a>
            ) : (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-24 items-center gap-3 p-3 hover:bg-muted/40"
              >
                <FileText className="size-5 shrink-0 text-primary" />
                <LearnerText2 component="span" className="min-w-0 truncate">
                  {item.fileName}
                </LearnerText2>
              </a>
            )}
            <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
              <LearnerText2
                component="span"
                className="min-w-0 truncate text-muted-foreground"
                title={item.title}
              >
                {item.title}
              </LearnerText2>
              {onRemove ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemove(item.id)}
                >
                  {t("remove")}
                </Button>
              ) : null}
            </div>
          </PageCard>
        </li>
      ))}
    </ul>
  );
}

export { requestJson } from "@/lib/request-json";

export function useLearnerSession(_nextPath = "/communities") {
  const { learner, checking } = useLearnerSessionState();
  return { learner: learner as Learner | null, checking };
}

function LoadingState({
  label,
  headerTitle,
  embedded = false,
}: {
  label: string;
  headerTitle: string;
  embedded?: boolean;
}) {
  const content = (
    <main className="flex min-h-[400px] items-center justify-center p-6">
      <CourseLitLoading label={label} />
    </main>
  );
  if (embedded) return content;
  return (
    <LearnerShell user={null} loading headerTitle={headerTitle}>
      {content}
    </LearnerShell>
  );
}

function parseCommunityDescription(value: string): TextEditorContent | null {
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
    // Communities created before rich-text support contain plain text.
  }
  return null;
}

function communityEditorContent(value: string): TextEditorContent | string {
  return parseCommunityDescription(value) ?? value;
}

function communityDescriptionHasContent(value: string) {
  const richText = parseCommunityDescription(value);
  if (!richText) return value.trim().length > 0;

  let hasContent = false;
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object" || hasContent) return;
    const record = node as { text?: unknown; content?: unknown };
    if (typeof record.text === "string" && record.text.trim()) {
      hasContent = true;
      return;
    }
    if (record.content && Array.isArray(record.content)) {
      for (const child of record.content) visit(child);
    }
  };
  visit(richText);
  return hasContent;
}

function CommunityDescription({
  value,
  className,
}: {
  value: string;
  className?: string;
}) {
  const theme = useSchoolThemeStyle();
  const textEditorLabels = useTextEditorLabels();
  const richText = parseCommunityDescription(value);
  if (richText) {
    return (
      <TextRenderer
        json={richText}
        theme={theme}
        className={className}
        labels={textEditorLabels}
      />
    );
  }
  return <LearnerText2 className={className}>{value}</LearnerText2>;
}

export function LearnerSpacePost({
  spaceId,
  postId,
  embedded = false,
}: {
  spaceId: string;
  postId: string;
  embedded?: boolean;
}) {
  const routePath = `/dashboard/s/${encodeURIComponent(spaceId)}/${encodeURIComponent(postId)}`;
  const { learner, checking } = useLearnerSession(routePath);
  const [spacePost, setSpacePost] = useState<
    (CommunityPost & { communityId: string; canModerate?: boolean }) | null
  >(null);
  const [spaceName, setSpaceName] = useState<string | null>(null);
  const [error, setError] = useState<"unavailable" | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const router = useRouter();
  const t = useTranslations("community");

  useEffect(() => {
    if (!learner) return;
    let active = true;
    setSpacePost(null);
    setSpaceName(null);
    setError(null);
    void requestJson<
      CommunityPost & {
        communityId: string;
        space?: { name: string };
        canModerate?: boolean;
      }
    >(
      `/api/v1/learner/spaces/${encodeURIComponent(spaceId)}/posts/${encodeURIComponent(postId)}`,
    )
      .then((post) => {
        if (active) {
          setSpacePost(post);
          setSpaceName(post.space?.name ?? null);
        }
      })
      .catch((caught) => {
        if (!active) return;
        // The API answers "not found" both for a removed post and for a space
        // the learner cannot open, so the page does not say which.
        const status = caught instanceof RequestError ? caught.status : 0;
        setError(status === 404 || status === 403 ? "unavailable" : "failed");
      });
    return () => {
      active = false;
    };
  }, [learner, postId, spaceId, attempt]);

  if (checking) {
    return (
      <LoadingState
        label={t("loading.discussion")}
        headerTitle={t("headerSpace")}
        embedded={embedded}
      />
    );
  }
  if (!learner) return null;
  if (error) {
    const content = (
      <main className="flex min-h-[400px] items-center justify-center p-6">
        <PageCard className="w-full max-w-md">
          <PageCardContent className="grid gap-3 text-center">
            <LearnerHeader2>
              {error === "unavailable"
                ? t("postPage.unavailableTitle")
                : t("postPage.failedTitle")}
            </LearnerHeader2>
            <LearnerText2 className="text-muted-foreground" role="alert">
              {error === "unavailable"
                ? t("postPage.unavailableBody")
                : t("postPage.failedBody")}
            </LearnerText2>
            <div className="mt-2 flex flex-wrap justify-center gap-2">
              {error === "failed" ? (
                <Button onClick={() => setAttempt((value) => value + 1)}>
                  {t("postPage.tryAgain")}
                </Button>
              ) : null}
              <Button
                variant={error === "failed" ? "outline" : "default"}
                onClick={() => router.push("/dashboard")}
              >
                {t("postPage.backToDashboard")}
              </Button>
            </div>
          </PageCardContent>
        </PageCard>
      </main>
    );
    if (embedded) return content;
    return (
      <LearnerShell user={learner} headerTitle={t("headerSpace")}>
        {content}
      </LearnerShell>
    );
  }
  if (!spacePost) {
    return (
      <LoadingState
        label={t("loading.discussion")}
        headerTitle={t("headerSpace")}
        embedded={embedded}
      />
    );
  }

  return (
    <LearnerCommunity
      communityId={spacePost.communityId}
      spaceId={spaceId}
      postId={postId}
      initialPost={spacePost}
      canModerateSpace={spacePost.canModerate === true}
      spaceName={spaceName ?? undefined}
      routePath={routePath}
      embedded={embedded}
    />
  );
}

export function LearnerCommunity({
  communityId,
  spaceId,
  postId,
  initialPost,
  canModerateSpace,
  spaceName,
  routePath,
  embedded = false,
}: {
  communityId: string;
  spaceId?: string;
  postId?: string;
  initialPost?: CommunityPost;
  /** Decided by the API for a space post: who moderates depends on the space. */
  canModerateSpace?: boolean;
  spaceName?: string;
  routePath?: string;
  embedded?: boolean;
}) {
  const { learner, checking } = useLearnerSession(
    routePath ??
      (spaceId && postId
        ? `/dashboard/s/${encodeURIComponent(spaceId)}/${encodeURIComponent(postId)}`
        : "/dashboard"),
  );
  const router = useRouter();
  const searchParams = useSearchParams();
  const [commentTargetId, setCommentTargetId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : window.location.hash.slice(1) || null,
  );
  const requestedCategory = searchParams.get("category") ?? "All";
  const requestedPostId = postId ?? searchParams.get("post");
  const shouldFocusReply = searchParams.get("reply") === "1";
  const spaceFeedPath = spaceId
    ? `/dashboard/s/${encodeURIComponent(spaceId)}`
    : "/dashboard";
  const postDetailPath = (targetPostId: string) =>
    spaceId ? `${spaceFeedPath}/${encodeURIComponent(targetPostId)}` : "/dashboard";
  const mediaAdapters = useLearnerCommunityMediaUploader();
  const mediaUploaderLabels = useMediaUploaderLabels();
  const t = useTranslations("community");
  const tc = useTranslations("common");
  const priceText = usePriceText();
  const untitledMedia = t("media.attachedMedia");
  const [community, setCommunity] = useState<Community | null>(null);
  const [plans, setPlans] = useState<CommunityPlan[]>([]);
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [comments, setComments] = useState<Record<string, CommunityComment[]>>({});
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState("All");
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [replyToCommentId, setReplyToCommentId] = useState<string | null>(null);
  const [subscribedPostIds, setSubscribedPostIds] = useState<Set<string>>(new Set());
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);
  const commentEditDraftRef = useRef("");
  const [postEditDraft, setPostEditDraft] = useState<PostDraft>({
    title: "",
    content: "",
    category: "General",
  });
  const postEditDraftRef = useRef(postEditDraft);
  const postEditMediaIdsRef = useRef<string[]>([]);
  const postDraftRef = useRef<PostDraft>({
    title: "",
    content: "",
    category: "General",
  });
  const commentDraftsRef = useRef<Record<string, string>>({});
  const postMediaRef = useRef<LearnerCommunityMedia[]>([]);
  const commentMediaRefs = useRef<Record<string, LearnerCommunityMedia[]>>({});
  const [postDraft, setPostDraft] = useState(postDraftRef.current);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentEditorVersions, setCommentEditorVersions] = useState<
    Record<string, number>
  >({});
  const [postMedia, setPostMedia] = useState<LearnerCommunityMedia[]>([]);
  const [postGifs, setPostGifs] = useState<string[]>([]);
  const [postVideos, setPostVideos] = useState<string[]>([]);
  const [postEditMedia, setPostEditMedia] = useState<MediaAttachment[]>([]);
  const [postEditGifs, setPostEditGifs] = useState<string[]>([]);
  const [postEditVideos, setPostEditVideos] = useState<string[]>([]);
  const [commentMedia, setCommentMedia] = useState<
    Record<string, LearnerCommunityMedia[]>
  >({});
  const [reportTarget, setReportTarget] = useState<{
    contentType: "post" | "comment" | "reply";
    contentId: string;
  } | null>(null);
  const [reportReason, setReportReason] = useState("");
  const [joinPlan, setJoinPlan] = useState<CommunityPlan | null>(null);
  const [joinDialogOpen, setJoinDialogOpen] = useState(false);
  const [joiningReason, setJoiningReason] = useState("");
  const joiningReasonRef = useRef("");
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: "post"; id: string }
    | { kind: "comment"; id: string; postId: string }
    | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [postDialogOpen, setPostDialogOpen] = useState(false);
  const [postsNextCursor, setPostsNextCursor] = useState<string | null>(null);
  const [postsPage, setPostsPage] = useState(1);
  const [postPages, setPostPages] = useState<CommunityPost[][]>([]);
  const [postPageCursors, setPostPageCursors] = useState<Record<number, string | null>>(
    {},
  );
  const [loadingMorePosts, setLoadingMorePosts] = useState(false);
  const [commentNextCursors, setCommentNextCursors] = useState<
    Record<string, string | null>
  >({});
  const [loadingMoreCommentsPostId, setLoadingMoreCommentsPostId] = useState<
    string | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPosts = useCallback(
    async (cursor?: string | null, category = activeCategory, page = 1) => {
      const body = await requestJson<{
        items: CommunityPost[];
        nextCursor: string | null;
      }>(
        communityPagePath(
          `/api/v1/learner/communities/${encodeURIComponent(communityId)}/posts`,
          cursor,
          category,
        ),
      );
      setPosts(body.items);
      setPostsPage(page);
      setPostPages((current) => {
        const next = [...current];
        next[page - 1] = body.items;
        return next.slice(0, page);
      });
      setPostPageCursors((current) => ({ ...current, [page]: body.nextCursor }));
      setPostsNextCursor(body.nextCursor);
      setSubscribedPostIds((current) => {
        const next = new Set(cursor ? current : []);
        for (const post of body.items) {
          if (post.subscribed) next.add(post.id);
          else next.delete(post.id);
        }
        return next;
      });
    },
    [activeCategory, communityId],
  );

  const load = useCallback(async () => {
    if (!learner) return;
    setLoading(true);
    setError(null);
    try {
      const [detail, planBody] = await Promise.all([
        requestJson<Community>(
          `/api/v1/learner/communities/${encodeURIComponent(communityId)}`,
        ),
        requestJson<{ items: CommunityPlan[] }>(
          `/api/v1/learner/communities/${encodeURIComponent(communityId)}/plans`,
        ),
      ]);
      setCommunity(detail);
      setPlans(planBody.items);
      if (initialPost) {
        setComments({});
        setCommentNextCursors({});
        setPostsPage(1);
        setPostPages([[initialPost]]);
        setPostPageCursors({ 1: null });
        setPosts([initialPost]);
        setPostsNextCursor(null);
        setSubscribedPostIds(
          initialPost.subscribed ? new Set([initialPost.id]) : new Set(),
        );
      } else if (detail.membership?.status === "active") {
        setComments({});
        setCommentNextCursors({});
        setPostsPage(1);
        setPostPages([]);
        setPostPageCursors({});
        await loadPosts(null, requestedCategory, 1);
      } else {
        setPosts([]);
        setPostsNextCursor(null);
        setPostsPage(1);
        setPostPages([]);
        setPostPageCursors({});
        setComments({});
        setCommentNextCursors({});
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.loadCommunity"),
      );
    } finally {
      setLoading(false);
    }
  }, [communityId, initialPost, learner, loadPosts, requestedCategory, t]);

  useEffect(() => {
    if (learner) void load();
  }, [learner, load]);

  useEffect(() => {
    postEditDraftRef.current = postEditDraft;
  }, [postEditDraft]);

  const hasCommunityMembership = community?.membership?.status === "active";
  const activeMember = Boolean(initialPost) || hasCommunityMembership;
  const focusedPost = postId ? posts.find((post) => post.id === postId) : null;
  const displayedPosts = postId ? (focusedPost ? [focusedPost] : []) : posts;
  const canModerate =
    canModerateSpace ??
    (hasCommunityMembership &&
      (community?.membership?.role === "moderator" ||
        community?.membership?.role === "owner"));
  const categoryOptions = useMemo(
    () => (community?.categories.length ? community.categories : ["General"]),
    [community?.categories],
  );
  const feedCategories = useMemo(
    () => ["All", ...categoryOptions.filter((category) => category !== "All")],
    [categoryOptions],
  );
  const visibleFeedCategories = showAllCategories
    ? feedCategories
    : feedCategories.slice(0, 3);
  const totalPostPages = Math.max(
    postsPage,
    Math.ceil((community?.postsCount ?? 0) / COMMUNITY_PAGE_SIZE),
  );

  useEffect(() => {
    if (!community) return;
    const nextCategory =
      requestedCategory === "All" || community.categories.includes(requestedCategory)
        ? requestedCategory
        : "All";
    setActiveCategory((current) => (current === nextCategory ? current : nextCategory));
  }, [community, requestedCategory]);

  function selectCategory(category: string) {
    setActiveCategory(category);
    setShowAllCategories(false);
    setExpandedPostId(null);
    setComments({});
    setCommentNextCursors({});
    setPostsPage(1);
    setPostPages([]);
    setPostPageCursors({});
    void loadPosts(null, category, 1).catch((caught) => {
      setError(
        caught instanceof Error ? caught.message : t("errors.loadDiscussions"),
      );
    });
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("post");
    if (category === "All") {
      nextParams.delete("category");
    } else {
      nextParams.set("category", category);
    }
    const query = nextParams.toString();
    router.replace(`${spaceFeedPath}${query ? `?${query}` : ""}`, { scroll: false });
  }

  function updatePostDraft(field: keyof PostDraft, value: string) {
    postDraftRef.current = { ...postDraftRef.current, [field]: value };
    setPostDraft(postDraftRef.current);
  }

  function updatePostEditContent(value: string) {
    const next = { ...postEditDraftRef.current, content: value };
    postEditDraftRef.current = next;
    setPostEditDraft(next);
  }

  function updatePostMedia(next: LearnerCommunityMedia[]) {
    postMediaRef.current = next;
    setPostMedia(next);
  }

  function selectPostEditMedia(selected: SelectedMedia<LearnerCommunityMedia>) {
    if (!selected.media) {
      setError(t("media.selectFirst"));
      return;
    }
    const media = selected.media;
    const nextIds = [
      ...postEditMediaIdsRef.current.filter((id) => id !== media.id),
      media.id,
    ];
    if (nextIds.length > 10) {
      setError(t("media.discussionLimit", { max: 10 }));
      return;
    }
    postEditMediaIdsRef.current = nextIds;
    setPostEditMedia((current) => [
      ...current.filter((item) => item.id !== media.id),
      selectedMediaToAttachment(media, untitledMedia),
    ]);
    setError(null);
  }

  function removePostEditMedia(id: string) {
    postEditMediaIdsRef.current = postEditMediaIdsRef.current.filter(
      (mediaId) => mediaId !== id,
    );
    setPostEditMedia((current) => current.filter((media) => media.id !== id));
  }

  function updateCommentMedia(postId: string, next: LearnerCommunityMedia[]) {
    commentMediaRefs.current = { ...commentMediaRefs.current, [postId]: next };
    setCommentMedia(commentMediaRefs.current);
  }

  function updateCommentDraft(postId: string, value: string) {
    commentDraftsRef.current = { ...commentDraftsRef.current, [postId]: value };
    setCommentDrafts(commentDraftsRef.current);
  }

  function resetCommentEditor(postId: string) {
    updateCommentDraft(postId, "");
    setCommentEditorVersions((current) => ({
      ...current,
      [postId]: (current[postId] ?? 0) + 1,
    }));
  }

  function toggleReplyTarget(postId: string, commentId: string) {
    setReplyToCommentId((current) => (current === commentId ? null : commentId));
    resetCommentEditor(postId);
  }

  function selectPostMedia(selected: SelectedMedia<LearnerCommunityMedia>) {
    if (!selected.media) {
      setError(t("media.selectFirst"));
      return;
    }
    const next = [
      ...postMediaRef.current.filter((item) => item.id !== selected.media?.id),
      selected.media,
    ];
    if (next.length > 10) {
      setError(t("media.discussionLimit", { max: 10 }));
      return;
    }
    updatePostMedia([...next]);
    setError(null);
  }

  function selectCommentMedia(
    postId: string,
    selected: SelectedMedia<LearnerCommunityMedia>,
  ) {
    if (!selected.media) {
      setError(t("media.selectFirst"));
      return;
    }
    const current = commentMediaRefs.current[postId] ?? [];
    const next = [
      ...current.filter((item) => item.id !== selected.media?.id),
      selected.media,
    ];
    if (next.length > 10) {
      setError(t("media.commentLimit", { max: 10 }));
      return;
    }
    updateCommentMedia(postId, next);
    setError(null);
  }

  function requestJoin(plan: CommunityPlan) {
    if (!community) return;
    const isFree = plan.kind === "free" || plan.type === "free";
    const requiresReason = isFree && !community.autoAcceptMembers;
    if (requiresReason) {
      joiningReasonRef.current = "";
      setJoiningReason("");
      setJoinPlan(plan);
      setJoinDialogOpen(true);
      return;
    }
    void checkout(plan, "");
  }

  async function checkout(plan: CommunityPlan, reason = "") {
    if (!community || joining) return;
    setJoining(true);
    setError(null);
    try {
      const checkout = await requestJson<{
        checkoutUrl: string | null;
        checkoutData?: {
          provider: "stripe" | "lemonsqueezy" | "razorpay";
          publicKey?: string;
          orderId?: string;
          subscriptionId?: string;
          customerEmail?: string;
          customerName?: string;
        } | null;
        status: string;
      }>(`/api/v1/learner/communities/${encodeURIComponent(community.id)}/checkout`, {
        method: "POST",
        headers: {
          "idempotency-key": `community-${community.id}-${plan.id}-${Date.now()}`,
        },
        body: JSON.stringify({ planId: plan.id, joiningReason: reason }),
      });
      if (checkout.checkoutUrl) {
        window.location.assign(checkout.checkoutUrl);
        return;
      }
      if (checkout.checkoutData?.provider === "razorpay") {
        await openRazorpayCheckout({
          data: {
            publicKey: checkout.checkoutData.publicKey ?? "",
            orderId: checkout.checkoutData.orderId,
            subscriptionId: checkout.checkoutData.subscriptionId,
            customerEmail: checkout.checkoutData.customerEmail,
            customerName: checkout.checkoutData.customerName,
          },
          name: community.name,
          description: plan.name,
        });
      }
      toast.success(
        plan.kind === "free"
          ? t("toasts.membershipRequested")
          : t("toasts.membershipProcessing"),
      );
      await load();
      // The sidebar lists the spaces this membership opens; tell it to reload
      // instead of waiting for the learner to refresh the page.
      window.dispatchEvent(new Event(LEARNER_ACCESS_CHANGED));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.join"),
      );
    } finally {
      setJoining(false);
    }
  }

  function submitJoinRequest() {
    if (!joiningReasonRef.current.trim() || joining) return;
    setJoinDialogOpen(false);
    if (!joinPlan) return;
    void checkout(joinPlan, joiningReasonRef.current.trim());
  }

  async function createPost(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = postDraftRef.current;
    if (!draft.title.trim() || !communityDescriptionHasContent(draft.content) || busy)
      return;
    setBusy(true);
    setError(null);
    try {
      await requestJson(
        `/api/v1/learner/communities/${encodeURIComponent(communityId)}/posts`,
        {
          method: "POST",
          body: JSON.stringify({
            ...draft,
            mediaIds: postMediaRef.current.map((media) => media.id),
            gifUrls: postGifs,
            videoUrls: postVideos,
          }),
        },
      );
      postDraftRef.current = { ...draft, title: "", content: "" };
      setPostDraft(postDraftRef.current);
      updatePostMedia([]);
      setPostGifs([]);
      setPostVideos([]);
      setPostDialogOpen(false);
      toast.success(t("toasts.postPublished"));
      await load();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.publishPost"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function loadMorePosts() {
    if (!postsNextCursor || loadingMorePosts) return;
    setLoadingMorePosts(true);
    setError(null);
    try {
      await loadPosts(postsNextCursor, activeCategory, postsPage + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("errors.loadMorePosts"));
    } finally {
      setLoadingMorePosts(false);
    }
  }

  function loadPreviousPosts() {
    if (postsPage <= 1 || loadingMorePosts) return;
    const previousPage = postPages[postsPage - 2];
    if (!previousPage) return;
    setPosts(previousPage);
    setPostsPage(postsPage - 1);
    setPostsNextCursor(postPageCursors[postsPage - 1] ?? null);
    setSubscribedPostIds((current) => {
      const next = new Set(current);
      for (const post of previousPage) {
        if (post.subscribed) next.add(post.id);
        else next.delete(post.id);
      }
      return next;
    });
  }

  const loadComments = useCallback(async (postId: string, cursor?: string | null) => {
    setError(null);
    try {
      const body = await requestJson<{
        items: CommunityComment[];
        nextCursor: string | null;
      }>(
        communityPagePath(
          `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/comments`,
          cursor,
        ),
      );
      setComments((current) => ({
        ...current,
        [postId]: cursor ? [...(current[postId] ?? []), ...body.items] : body.items,
      }));
      setCommentNextCursors((current) => ({ ...current, [postId]: body.nextCursor }));
      setExpandedPostId(postId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("errors.loadComments"));
    }
  }, [t]);

  useEffect(() => {
    if (!requestedPostId || !activeMember || expandedPostId === requestedPostId) return;
    const visiblePost = posts.find((post) => post.id === requestedPostId);
    if (visiblePost) {
      void loadComments(visiblePost.id);
      return;
    }

    let active = true;
    void requestJson<CommunityPost>(
      `/api/v1/learner/community-posts/${encodeURIComponent(requestedPostId)}`,
    )
      .then((post) => {
        if (!active) return;
        setPosts((current) =>
          current.some((item) => item.id === post.id) ? current : [post, ...current],
        );
        setSubscribedPostIds((current) => {
          const next = new Set(current);
          if (post.subscribed) next.add(post.id);
          else next.delete(post.id);
          return next;
        });
      })
      .catch((caught) => {
        if (active) {
          setError(
            caught instanceof Error
              ? caught.message
              : t("errors.loadDiscussion"),
          );
        }
      });
    return () => {
      active = false;
    };
  }, [activeMember, expandedPostId, loadComments, posts, requestedPostId, t]);

  useEffect(() => {
    function updateCommentTarget() {
      setCommentTargetId(window.location.hash.slice(1) || null);
    }
    window.addEventListener("hashchange", updateCommentTarget);
    return () => window.removeEventListener("hashchange", updateCommentTarget);
  }, []);

  useEffect(() => {
    if (!commentTargetId || !requestedPostId || expandedPostId !== requestedPostId)
      return;
    let cancelled = false;
    let attempts = 0;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const findTarget = () => {
      if (cancelled) return;
      const target = document.getElementById(commentTargetId);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      attempts += 1;
      if (attempts < 30) timeoutId = setTimeout(findTarget, 50);
    };

    const frame = window.requestAnimationFrame(findTarget);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [commentTargetId, expandedPostId, requestedPostId]);

  async function loadMoreComments(postId: string) {
    const cursor = commentNextCursors[postId];
    if (!cursor || loadingMoreCommentsPostId) return;
    setLoadingMoreCommentsPostId(postId);
    try {
      await loadComments(postId, cursor);
    } catch {
      // loadComments reports the request error in the shared error state.
    } finally {
      setLoadingMoreCommentsPostId(null);
    }
  }

  async function createComment(postId: string, parentCommentId: string | null) {
    const draft = commentDraftsRef.current[postId]?.trim() ?? "";
    if (!communityDescriptionHasContent(draft) || busy) return;
    setBusy(true);
    try {
      await requestJson(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/comments`,
        {
          method: "POST",
          body: JSON.stringify({
            content: draft,
            parentCommentId,
            mediaIds: (commentMediaRefs.current[postId] ?? []).map((media) => media.id),
          }),
        },
      );
      resetCommentEditor(postId);
      updateCommentMedia(postId, []);
      setReplyToCommentId(null);
      await loadComments(postId);
      setPosts((current) =>
        current.map((post) =>
          post.id === postId
            ? { ...post, commentsCount: post.commentsCount + 1 }
            : post,
        ),
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.addComment"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function toggleReaction(postId: string, emoji: string) {
    try {
      const body = await requestJson<{ active: boolean }>(
        `/api/v1/learner/communities/${encodeURIComponent(communityId)}/reactions`,
        {
          method: "POST",
          body: JSON.stringify({ entityType: "post", entityId: postId, emoji }),
        },
      );
      setPosts((current) =>
        current.map((post) =>
          post.id === postId
            ? {
                ...post,
                reactions: updateReactionItems(post.reactions, emoji, body.active),
              }
            : post,
        ),
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.reactPost"),
      );
    }
  }

  async function toggleCommentReaction(comment: CommunityComment, emoji: string) {
    try {
      const body = await requestJson<{ active: boolean }>(
        `/api/v1/learner/communities/${encodeURIComponent(communityId)}/reactions`,
        {
          method: "POST",
          body: JSON.stringify({
            entityType: comment.parentCommentId ? "reply" : "comment",
            entityId: comment.id,
            emoji,
          }),
        },
      );
      setComments((current) => ({
        ...current,
        [comment.postId]: (current[comment.postId] ?? []).map((item) =>
          item.id === comment.id
            ? {
                ...item,
                reactions: updateReactionItems(item.reactions, emoji, body.active),
              }
            : item,
        ),
      }));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.reactComment"),
      );
    }
  }

  async function toggleSubscription(postId: string) {
    const subscribed = !subscribedPostIds.has(postId);
    try {
      const body = await requestJson<{ subscribed: boolean }>(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/subscription`,
        { method: "POST", body: JSON.stringify({ subscribed }) },
      );
      setSubscribedPostIds((current) => {
        const next = new Set(current);
        if (body.subscribed) next.add(postId);
        else next.delete(postId);
        return next;
      });
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.updateNotifications"),
      );
    }
  }

  function openPostReply(targetPostId: string) {
    if (embedded) {
      if (expandedPostId !== targetPostId) void loadComments(targetPostId);
      return;
    }
    router.push(`${postDetailPath(targetPostId)}?reply=1`);
  }

  function reportPost(postId: string) {
    setReportTarget({ contentType: "post", contentId: postId });
    setReportReason("");
  }

  function reportComment(comment: CommunityComment) {
    setReportTarget({
      contentType: comment.parentCommentId ? "reply" : "comment",
      contentId: comment.id,
    });
    setReportReason("");
  }

  async function submitReport() {
    if (!reportTarget || !reportReason.trim()) return;
    try {
      await requestJson(
        `/api/v1/learner/communities/${encodeURIComponent(communityId)}/reports`,
        {
          method: "POST",
          body: JSON.stringify({
            ...reportTarget,
            reason: reportReason.trim(),
          }),
        },
      );
      setReportTarget(null);
      setReportReason("");
      toast.success(t("toasts.reported"));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.report"),
      );
    }
  }

  async function deletePost(postId: string) {
    try {
      await requestJson(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}`,
        {
          method: "DELETE",
        },
      );
      setPosts((current) => current.filter((post) => post.id !== postId));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.deletePost"),
      );
    }
  }

  async function deleteComment(postId: string, commentId: string) {
    try {
      await requestJson(
        `/api/v1/learner/community-comments/${encodeURIComponent(commentId)}`,
        {
          method: "DELETE",
        },
      );
      setPosts((current) =>
        current.map((post) =>
          post.id === postId
            ? { ...post, commentsCount: Math.max(0, post.commentsCount - 1) }
            : post,
        ),
      );
      await loadComments(postId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.deleteComment"),
      );
    }
  }

  function startEditingComment(comment: CommunityComment) {
    commentEditDraftRef.current = comment.content;
    setEditingCommentId(comment.id);
  }

  async function saveCommentEdit(postId: string, commentId: string) {
    const content = commentEditDraftRef.current;
    if (!communityDescriptionHasContent(content) || savingCommentEdit) return;
    setSavingCommentEdit(true);
    try {
      const updated = await requestJson<CommunityComment>(
        `/api/v1/learner/community-comments/${encodeURIComponent(commentId)}`,
        { method: "PATCH", body: JSON.stringify({ content }) },
      );
      setComments((current) => ({
        ...current,
        [postId]: (current[postId] ?? []).map((comment) =>
          comment.id === updated.id ? { ...comment, ...updated } : comment,
        ),
      }));
      setEditingCommentId(null);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.updateComment"),
      );
    } finally {
      setSavingCommentEdit(false);
    }
  }

  function requestDeletePost(postId: string) {
    setDeleteTarget({ kind: "post", id: postId });
  }

  function requestDeleteComment(postId: string, commentId: string) {
    setDeleteTarget({ kind: "comment", id: commentId, postId });
  }

  function confirmDelete() {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    if (target.kind === "post") {
      void deletePost(target.id);
    } else {
      void deleteComment(target.postId, target.id);
    }
  }

  function startEditing(post: CommunityPost) {
    const draft = { title: post.title, content: post.content, category: post.category };
    postEditDraftRef.current = draft;
    postEditMediaIdsRef.current = post.media.map((media) => media.id);
    setPostEditMedia(post.media.map(communityMediaToAttachment));
    setPostEditGifs(post.gifUrls);
    setPostEditVideos(post.videoUrls);
    setPostEditDraft(draft);
    setEditingPostId(post.id);
  }

  async function savePostEdit(postId: string) {
    const draft = postEditDraftRef.current;
    if (!draft.title.trim() || !communityDescriptionHasContent(draft.content)) return;
    try {
      const updated = await requestJson<CommunityPost>(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            ...draft,
            mediaIds: postEditMediaIdsRef.current,
            gifUrls: postEditGifs,
            videoUrls: postEditVideos,
          }),
        },
      );
      setPosts((current) =>
        current.map((post) => (post.id === updated.id ? updated : post)),
      );
      setSubscribedPostIds((current) => {
        const next = new Set(current);
        if (updated.subscribed) next.add(updated.id);
        else next.delete(updated.id);
        return next;
      });
      setEditingPostId(null);
      setPostEditMedia([]);
      setPostEditGifs([]);
      setPostEditVideos([]);
      postEditMediaIdsRef.current = [];
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.updatePost"),
      );
    }
  }

  async function togglePin(post: CommunityPost) {
    try {
      const updated = await requestJson<CommunityPost>(
        `/api/v1/learner/community-posts/${encodeURIComponent(post.id)}`,
        { method: "PATCH", body: JSON.stringify({ pinned: !post.pinned }) },
      );
      setPosts((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("errors.pinPost"),
      );
    }
  }

  function commentComposer(targetPostId: string, parentCommentId: string | null) {
    const isReply = Boolean(parentCommentId);
    return (
      <div className="grid gap-3">
        <MediaAttachments
          items={(commentMedia[targetPostId] ?? []).map((media) =>
            selectedMediaToAttachment(media, untitledMedia),
          )}
          onRemove={(id) =>
            updateCommentMedia(
              targetPostId,
              (commentMediaRefs.current[targetPostId] ?? []).filter(
                (media) => media.id !== id,
              ),
            )
          }
        />
        <LearnerRichTextEditor
          key={[
            targetPostId,
            parentCommentId ?? "comment",
            commentEditorVersions[targetPostId] ?? 0,
          ].join("-")}
          initialContent={communityEditorContent(commentDrafts[targetPostId] ?? "")}
          onChange={(document) =>
            updateCommentDraft(targetPostId, JSON.stringify(document))
          }
          placeholder={
            isReply ? t("comments.replyPlaceholder") : t("comments.commentPlaceholder")
          }
          autoFocus={isReply || Boolean(postId && shouldFocusReply)}
          showToolbar={false}
          className="rounded-md border bg-background"
          editorClassName="min-h-[100px]"
        />
        <div className="flex flex-wrap justify-end gap-2">
          <MediaUploadDialog<LearnerCommunityMedia>
            {...mediaAdapters}
            title={t("media.attachTitle")}
            description={t("media.attachToComment")}
            labels={mediaUploaderLabels}
            acceptedTypes={COMMUNITY_MEDIA_ACCEPTED_TYPES}
            allowUnsplash={false}
            maxUploadBytes={100_000_000}
            onSelect={(selected) => selectCommentMedia(targetPostId, selected)}
          >
            <Button type="button" variant="outline" size="sm">
              <Paperclip className="size-4" /> {t("media.attach")}
            </Button>
          </MediaUploadDialog>
          {isReply ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                resetCommentEditor(targetPostId);
                setReplyToCommentId(null);
              }}
            >
              {tc("cancel")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={
              busy || !communityDescriptionHasContent(commentDrafts[targetPostId] ?? "")
            }
            onClick={() => void createComment(targetPostId, parentCommentId)}
          >
            <Send className="size-4" /> {isReply ? t("comments.reply") : t("comments.comment")}
          </Button>
        </div>
      </div>
    );
  }

  if (checking) {
    return (
      <LoadingState
        label={t("loading.community")}
        headerTitle={
          postId
            ? (spaceName ?? t("headerSpace"))
            : (community?.name ?? t("headerCommunity"))
        }
        embedded={embedded}
      />
    );
  }
  if (!learner) return null;

  const content = (
    <main
        className={`grid items-start content-start gap-6 ${
          postId ? "mx-auto w-full max-w-4xl lg:grid-cols-1" : "lg:grid-cols-3"
        }`}
      >
        <div
          className={`grid min-w-0 content-start gap-6 self-start lg:col-start-1 lg:row-start-1 ${
            postId ? "lg:col-span-1" : "lg:col-span-2"
          }`}
        >
          {error ? (
            <LearnerText2 className="text-destructive" role="alert">
              {error}
            </LearnerText2>
          ) : null}
          {loading ? <CourseLitLoading label={t("loading.discussions")} /> : null}
          {!loading && community && !activeMember ? (
            <PageCard>
              <PageCardContent className="grid gap-4">
                <LearnerHeader2>
                  {community.membership?.status === "pending"
                    ? t("join.pendingTitle")
                    : t("join.title")}
                </LearnerHeader2>
                <LearnerText2 className="text-muted-foreground">
                  {community.membership?.status === "pending"
                    ? t("join.pendingBody")
                    : community.joiningReasonText || t("join.defaultBody")}
                </LearnerText2>
                {!community.membership ||
                ["rejected", "payment_failed", "expired"].includes(
                  community.membership.status,
                ) ? (
                  <div className="grid gap-4">
                    {plans.length > 0 ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {plans.map((plan) => (
                          <PageCard key={plan.id}>
                            <PageCardContent className="grid gap-4">
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <LearnerHeader3>{plan.name}</LearnerHeader3>
                                  {plan.description ? (
                                    <LearnerText2 className="mt-1 text-muted-foreground">
                                      {plan.description}
                                    </LearnerText2>
                                  ) : null}
                                </div>
                                <LearnerText2 component="span" className="font-medium">
                                  {formatPrice(plan.amountMinor, plan.currency, { text: priceText })}
                                </LearnerText2>
                              </div>
                              <Button
                                type="button"
                                onClick={() => requestJoin(plan)}
                                disabled={joining}
                              >
                                {joining
                                  ? t("join.joining")
                                  : plan.kind === "free"
                                    ? t("join.joinCommunity")
                                    : t("join.continueToPayment")}
                              </Button>
                            </PageCardContent>
                          </PageCard>
                        ))}
                      </div>
                    ) : (
                      <LearnerText2>{t("join.noPlans")}</LearnerText2>
                    )}
                  </div>
                ) : null}
              </PageCardContent>
            </PageCard>
          ) : null}
          {!loading && activeMember ? (
            <div className="grid min-w-0 content-start gap-6 self-start">
              {!postId ? (
                <LearnerPostComposerDialog
                  open={postDialogOpen}
                  onOpenChange={setPostDialogOpen}
                  trigger={
                    <PageCard className="cursor-text transition-colors hover:border-primary/60">
                      <PageCardContent className="py-4">
                        <LearnerText2 className="text-muted-foreground">
                          {t("feed.writeSomething")}
                        </LearnerText2>
                      </PageCardContent>
                    </PageCard>
                  }
                  learnerName={learner.name || learner.email}
                  destinations={categoryOptions.map((category) => ({
                    id: category,
                    name: category,
                  }))}
                  destinationId={postDraft.category}
                  destinationLabel={t("feed.selectCategory")}
                  destinationLocked={false}
                  onDestinationChange={(category) =>
                    updatePostDraft("category", category)
                  }
                  title={postDraft.title}
                  onTitleChange={(value) => updatePostDraft("title", value)}
                  content={postDraft.content}
                  onContentChange={(value) => updatePostDraft("content", value)}
                  media={postMedia}
                  mediaAdapters={mediaAdapters}
                  onMediaSelected={selectPostMedia}
                  onMediaRemove={(id) =>
                    updatePostMedia(
                      postMediaRef.current.filter((media) => media.id !== id),
                    )
                  }
                  gifUrls={postGifs}
                  onGifSelect={(url) =>
                    setPostGifs((current) => withGif(current, url))
                  }
                  onGifRemove={(url) =>
                    setPostGifs((current) =>
                      current.filter((item) => item !== url),
                    )
                  }
                  videoUrls={postVideos}
                  onVideoAdd={(url) =>
                    setPostVideos((current) => withVideo(current, url))
                  }
                  onVideoRemove={(url) =>
                    setPostVideos((current) =>
                      current.filter((item) => item !== url),
                    )
                  }
                  canSubmit={Boolean(
                    postDraft.title.trim() &&
                      communityDescriptionHasContent(postDraft.content),
                  )}
                  submitting={busy}
                  onSubmit={(event) => void createPost(event)}
                />
              ) : null}
              {!postId ? (
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="tablist"
                  aria-label={t("feed.categories")}
                >
                  {visibleFeedCategories.map((category) => {
                    const active = category === activeCategory;
                    return (
                      <Button
                        key={category}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        variant={active ? "secondary" : "outline"}
                        size="sm"
                        onClick={() => selectCategory(category)}
                      >
                        {category === "All" ? t("feed.allCategories") : category}
                      </Button>
                    );
                  })}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowAllCategories((current) => !current)}
                  >
                    {showAllCategories ? t("feed.fewerCategories") : t("feed.moreCategories")}
                  </Button>
                </div>
              ) : null}
              {!postId &&
              community?.banner &&
              communityDescriptionHasContent(community.banner) ? (
                <PageCard
                  role="note"
                  aria-label={t("feed.welcomeBanner")}
                  className="border-primary/30 bg-primary/5"
                >
                  <PageCardContent className="flex items-start gap-3 py-4">
                    <Megaphone className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
                    <CommunityDescription value={community.banner} />
                  </PageCardContent>
                </PageCard>
              ) : null}
              <section className="grid gap-4" aria-label={t("feed.discussionsLabel")}>
                {!postId ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <LearnerHeader2>{t("feed.discussions")}</LearnerHeader2>
                    <LearnerText2 component="span" className="text-muted-foreground">
                      {t("feed.postCount", { count: community?.postsCount ?? 0 })}
                    </LearnerText2>
                  </div>
                ) : null}
                {displayedPosts.length === 0 ? (
                  <PageCard>
                    <PageCardContent className="text-muted-foreground">
                      {postId ? t("feed.noLongerAvailable") : t("feed.empty")}
                    </PageCardContent>
                  </PageCard>
                ) : null}
                {displayedPosts.map((post) => (
                  <PageCard
                    key={post.id}
                    isLink={!postId}
                    className="min-w-0"
                    onClick={(event) => {
                      if (
                        (event.target as HTMLElement).closest(
                          "button,a,input,textarea,select,[contenteditable='true']",
                        )
                      ) {
                        return;
                      }
                      if (!postId && editingPostId !== post.id) {
                        router.push(postDetailPath(post.id));
                      }
                    }}
                  >
                    <PageCardContent className="grid gap-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <LearnerAvatar className="size-10">
                            {post.author?.imageUrl ? (
                              <LearnerAvatarImage
                                src={post.author.imageUrl}
                                alt={post.author.name}
                              />
                            ) : null}
                            <LearnerAvatarFallback>
                              {(post.author?.name ?? "C").slice(0, 1).toUpperCase()}
                            </LearnerAvatarFallback>
                          </LearnerAvatar>
                          <div className="min-w-0">
                            <LearnerText2 className="truncate font-medium">
                              {post.author?.name ??
                                (post.authorKind === "admin"
                                  ? t("feed.admin")
                                  : t("feed.member"))}
                            </LearnerText2>
                            <LearnerText2 className="text-sm text-muted-foreground">
                              <CreatedDate value={post.createdAt} />
                              <EditedNote editedAt={post.editedAt} /> · {post.category}
                            </LearnerText2>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {post.pinned === true ? (
                            <Pin
                              className="size-4 text-muted-foreground"
                              aria-label={t("feed.pinned")}
                            />
                          ) : null}
                          {postId ? (
                            <PostActionsMenu
                              onReport={
                                isOwnedByLearner(post, learner)
                                  ? undefined
                                  : () => reportPost(post.id)
                              }
                              onEdit={
                                isOwnedByLearner(post, learner)
                                  ? () => startEditing(post)
                                  : undefined
                              }
                              onDelete={
                                isOwnedByLearner(post, learner) || canModerate
                                  ? () => requestDeletePost(post.id)
                                  : undefined
                              }
                              pinned={post.pinned === true}
                              onTogglePin={
                                canModerate ? () => void togglePin(post) : undefined
                              }
                            />
                          ) : null}
                          {editingPostId === post.id ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void savePostEdit(post.id)}
                            >
                              {tc("save")}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      {editingPostId === post.id ? (
                        <div className="grid gap-4">
                          <LearnerInput
                            value={postEditDraft.title}
                            onChange={(event) =>
                              setPostEditDraft((current) => ({
                                ...current,
                                title: event.target.value,
                              }))
                            }
                            className="h-9"
                            aria-label={t("feed.editTitle")}
                          />
                          <LearnerRichTextEditor
                            key={`${post.id}-${editingPostId}`}
                            initialContent={communityEditorContent(
                              postEditDraft.content,
                            )}
                            onChange={(document) =>
                              updatePostEditContent(JSON.stringify(document))
                            }
                            placeholder={t("feed.editPlaceholder")}
                            className="rounded-md border bg-background"
                            editorClassName="min-h-[120px]"
                          />
                          <MediaAttachments
                            items={postEditMedia}
                            onRemove={removePostEditMedia}
                          />
                          <LearnerPostGifs
                            urls={postEditGifs}
                            onRemove={(url) =>
                              setPostEditGifs((current) =>
                                current.filter((item) => item !== url),
                              )
                            }
                          />
                          <LearnerPostVideos
                            urls={postEditVideos}
                            onRemove={(url) =>
                              setPostEditVideos((current) =>
                                current.filter((item) => item !== url),
                              )
                            }
                          />
                          <MediaUploadDialog<LearnerCommunityMedia>
                            {...mediaAdapters}
                            title={t("media.attachTitle")}
                            description={t("media.attachToDiscussion")}
                            labels={mediaUploaderLabels}
                            acceptedTypes={COMMUNITY_MEDIA_ACCEPTED_TYPES}
                            allowUnsplash={false}
                            maxUploadBytes={100_000_000}
                            onSelect={selectPostEditMedia}
                          >
                            <Button type="button" variant="outline" size="sm">
                              <Paperclip className="size-4" /> {t("media.uploadFile")}
                            </Button>
                          </MediaUploadDialog>
                          <LearnerYoutubePicker
                            label={t("feed.addYoutubeVideo")}
                            disabled={postEditVideos.length >= MAX_POST_VIDEOS}
                            onAdd={(url) =>
                              setPostEditVideos((current) => withVideo(current, url))
                            }
                          />
                          <LearnerGifPicker
                            variant="outline"
                            label={t("feed.addGif")}
                            disabled={postEditGifs.length >= MAX_POST_GIFS}
                            onSelect={(url) =>
                              setPostEditGifs((current) => withGif(current, url))
                            }
                          />
                        </div>
                      ) : (
                        <LearnerHeader3>{post.title}</LearnerHeader3>
                      )}
                      {editingPostId === post.id ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingPostId(null)}
                        >
                          {tc("cancel")}
                        </Button>
                      ) : (
                        <CommunityDescription
                          value={post.content}
                          className="text-sm leading-6 text-muted-foreground"
                        />
                      )}
                      {editingPostId === post.id ? null : (
                        <>
                          <MediaAttachments
                            items={post.media.map(communityMediaToAttachment)}
                          />
                          <LearnerPostGifs urls={post.gifUrls} />
                          <LearnerPostVideos urls={post.videoUrls} />
                        </>
                      )}
                      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                        <CommunityReactionsBar
                          reactions={post.reactions}
                          onReact={(emoji) => void toggleReaction(post.id, emoji)}
                          onReply={() => openPostReply(post.id)}
                          repliesCount={post.commentsCount}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            subscribedPostIds.has(post.id) ? "secondary" : "ghost"
                          }
                          onClick={() => void toggleSubscription(post.id)}
                        >
                          <Bell className="size-4" />{" "}
                          {subscribedPostIds.has(post.id) ? t("feed.following") : t("feed.follow")}
                        </Button>
                      </div>
                      {expandedPostId === post.id ? (
                        <div className="grid gap-4 border-t pt-4">
                          {(comments[post.id] ?? []).map((comment) => (
                            <div
                              key={comment.id}
                              id={comment.id}
                              className={
                                "grid gap-2 text-sm " +
                                (comment.parentCommentId ? "ml-10" : "")
                              }
                            >
                              <div className="flex items-start gap-3">
                                <LearnerAvatar className="size-9">
                                  {comment.author?.imageUrl ? (
                                    <LearnerAvatarImage
                                      src={comment.author.imageUrl}
                                      alt={comment.author.name}
                                    />
                                  ) : null}
                                  <LearnerAvatarFallback>
                                    {(comment.author?.name ?? "C")
                                      .slice(0, 1)
                                      .toUpperCase()}
                                  </LearnerAvatarFallback>
                                </LearnerAvatar>
                                <div className="grid min-w-0 flex-1 gap-2">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                                      <LearnerText2
                                        component="span"
                                        className="font-medium text-foreground"
                                      >
                                        {comment.author?.name ??
                                          (comment.authorKind === "admin"
                                            ? t("feed.admin")
                                            : t("feed.member"))}
                                      </LearnerText2>
                                      <span>
                                        <CreatedDate value={comment.createdAt} />
                                        {!comment.deletedAt ? (
                                          <EditedNote editedAt={comment.editedAt} />
                                        ) : null}
                                      </span>
                                    </div>
                                    {!comment.deletedAt ? (
                                      <PostActionsMenu
                                        onEdit={
                                          isOwnedByLearner(comment, learner) &&
                                          editingCommentId !== comment.id
                                            ? () => startEditingComment(comment)
                                            : undefined
                                        }
                                        onDelete={
                                          isOwnedByLearner(comment, learner) ||
                                          canModerate
                                            ? () =>
                                                requestDeleteComment(
                                                  post.id,
                                                  comment.id,
                                                )
                                            : undefined
                                        }
                                        onReport={
                                          !isOwnedByLearner(comment, learner)
                                            ? () => reportComment(comment)
                                            : undefined
                                        }
                                      />
                                    ) : null}
                                  </div>
                                  {comment.deletedAt ? (
                                    <p className="italic text-muted-foreground">
                                      {t("feed.deleted")}
                                    </p>
                                  ) : (
                                    <>
                                      {editingCommentId === comment.id ? (
                                        <div className="grid gap-2">
                                          <LearnerRichTextEditor
                                            key={`comment-edit-${comment.id}`}
                                            initialContent={communityEditorContent(
                                              comment.content,
                                            )}
                                            onChange={(document) => {
                                              commentEditDraftRef.current =
                                                JSON.stringify(document);
                                            }}
                                            placeholder={t("comments.commentPlaceholder")}
                                            showToolbar={false}
                                            className="rounded-md border bg-background"
                                            editorClassName="min-h-[80px]"
                                          />
                                          <div className="flex justify-end gap-2">
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              disabled={savingCommentEdit}
                                              onClick={() => setEditingCommentId(null)}
                                            >
                                              {tc("cancel")}
                                            </Button>
                                            <Button
                                              type="button"
                                              size="sm"
                                              disabled={savingCommentEdit}
                                              onClick={() =>
                                                void saveCommentEdit(post.id, comment.id)
                                              }
                                            >
                                              {savingCommentEdit ? t("feed.saving") : tc("save")}
                                            </Button>
                                          </div>
                                        </div>
                                      ) : (
                                        <CommunityDescription value={comment.content} />
                                      )}
                                      <MediaAttachments
                                        items={comment.media.map(
                                          communityMediaToAttachment,
                                        )}
                                      />
                                    </>
                                  )}
                                  <div className="flex flex-wrap items-center gap-2 text-xs">
                                    {!comment.deletedAt ? (
                                      <CommunityReactionsBar
                                        reactions={comment.reactions}
                                        onReact={(emoji) =>
                                          void toggleCommentReaction(comment, emoji)
                                        }
                                        onReply={() =>
                                          toggleReplyTarget(post.id, comment.id)
                                        }
                                      />
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                              {replyToCommentId === comment.id
                                ? commentComposer(post.id, comment.id)
                                : null}
                            </div>
                          ))}
                          {commentNextCursors[post.id] ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={loadingMoreCommentsPostId === post.id}
                              onClick={() => void loadMoreComments(post.id)}
                            >
                              {loadingMoreCommentsPostId === post.id ? (
                                <CourseLitLoadingIcon size={14} />
                              ) : (
                                t("feed.loadMoreComments")
                              )}
                            </Button>
                          ) : null}
                          {!replyToCommentId ? commentComposer(post.id, null) : null}
                        </div>
                      ) : null}
                    </PageCardContent>
                  </PageCard>
                ))}
                {!postId && (postsPage > 1 || postsNextCursor) ? (
                  <nav
                    className="flex items-center justify-center gap-3 pt-2"
                    aria-label={t("feed.pages")}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={postsPage <= 1 || loadingMorePosts}
                      onClick={loadPreviousPosts}
                    >
                      <ChevronLeft className="size-4" /> {t("feed.previous")}
                    </Button>
                    <LearnerText2 component="span" className="tabular-nums">
                      {postsPage}
                    </LearnerText2>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t("feed.loadMorePosts")}
                      disabled={!postsNextCursor || loadingMorePosts}
                      onClick={() => void loadMorePosts()}
                    >
                      {t("feed.next")} <ChevronRight className="size-4" />
                    </Button>
                    <LearnerText2 component="span" className="text-muted-foreground">
                      {t("feed.pageTotal", { total: totalPostPages })}
                    </LearnerText2>
                  </nav>
                ) : null}
              </section>
            </div>
          ) : null}
        </div>
        <AlertDialog
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("deleteDialog.title", { kind: deleteTarget?.kind ?? "post" })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("deleteDialog.description")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button asChild variant="outline">
                <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
              </Button>
              <Button asChild variant="destructive">
                <AlertDialogAction onClick={confirmDelete}>
                  {t("deleteDialog.confirm")}
                </AlertDialogAction>
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <Dialog
          open={joinDialogOpen}
          onOpenChange={(open) => {
            setJoinDialogOpen(open);
            if (!open) {
              joiningReasonRef.current = "";
              setJoiningReason("");
              setJoinPlan(null);
            }
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("join.title")}</DialogTitle>
              <DialogDescription>
                {community?.joiningReasonText || t("join.reasonDescription")}
              </DialogDescription>
            </DialogHeader>
            <LearnerTextarea
              value={joiningReason}
              onChange={(event) => {
                joiningReasonRef.current = event.target.value;
                setJoiningReason(event.target.value);
              }}
              placeholder={t("join.reasonPlaceholder")}
              aria-label={t("join.reasonPlaceholder")}
              rows={4}
              maxLength={2000}
              className="w-full resize-y"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setJoinDialogOpen(false)}
              >
                {tc("cancel")}
              </Button>
              <Button
                type="button"
                disabled={!joiningReason.trim() || joining}
                onClick={submitJoinRequest}
              >
                {joining ? t("join.joining") : t("join.submit")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog
          open={Boolean(reportTarget)}
          onOpenChange={(open) => {
            if (!open) {
              setReportTarget(null);
              setReportReason("");
            }
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("reportDialog.title")}</DialogTitle>
              <DialogDescription>
                {t("reportDialog.description")}
              </DialogDescription>
            </DialogHeader>
            <LearnerTextarea
              value={reportReason}
              onChange={(event) => setReportReason(event.target.value)}
              placeholder={t("reportDialog.placeholder")}
              aria-label={t("reportDialog.label")}
              rows={4}
              maxLength={2000}
              className="w-full resize-y"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setReportTarget(null);
                  setReportReason("");
                }}
              >
                {tc("cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={!reportReason.trim()}
                onClick={() => void submitReport()}
              >
                {t("reportDialog.submit")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
    </main>
  );

  if (embedded) return content;

  return (
    <LearnerShell
      user={learner}
      headerTitle={
        postId ? (spaceName ?? t("headerSpace")) : (community?.name ?? t("headerCommunity"))
      }
      headerTitleHref={postId ? spaceFeedPath : undefined}
      headerContext={postId ? (focusedPost?.title ?? t("headerDiscussion")) : undefined}
    >
      {content}
    </LearnerShell>
  );
}
