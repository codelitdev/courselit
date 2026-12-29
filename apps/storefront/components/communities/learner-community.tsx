"use client";

import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { formatPlanPrice } from "@/lib/price";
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
  Bookmark,
  BookmarkCheck,
  EllipsisVertical,
  Flag,
  MessageSquare,
  MessageSquareOff,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Reply,
  Send,
  ShieldAlert,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { useMediaUploaderLabels, useTextEditorLabels } from "@/components/frontlit-labels";
import { usePriceText } from "@/components/use-price-text";
import { useLearnerSessionState } from "@/components/auth/learner-session";
import { LearnerShell } from "@/components/layout/learner-shell";
import { publicApiPath, useSchoolId } from "@/components/school-context";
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
  LearnerDropdownMenuItem,
  LearnerHeader2,
  LearnerHeader3,
  LearnerInput,
  LearnerReactionPicker,
  LearnerSelect,
  LearnerSelectContent,
  LearnerSelectItem,
  LearnerSelectTrigger,
  LearnerSelectValue,
  LearnerText2,
  LearnerTextarea,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import { savePostRequest } from "@/lib/saved-posts";
import {
  type LearnerCommunityMedia,
  useLearnerCommunityMediaUploader,
} from "@/lib/community-media-uploader";
import { openRazorpayCheckout } from "@/lib/razorpay";
import { assertCommunityContentFits } from "@/lib/community-content";
import {
  commentIdFromHash,
  insertComment,
  mergeCommentPage,
  removeComment,
} from "@/lib/community-comments";
import { RequestError, requestJson } from "@/lib/request-json";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";
import {
  LearnerGifPicker,
  MAX_POST_GIFS,
  withGif,
} from "./learner-gif-picker";
import { LEARNER_ACCESS_CHANGED } from "@/lib/learner-access-events";
import { announceCommunityActivity } from "@/lib/learner-community-activity";
import { LearnerPostAttachments } from "./learner-post-attachments";
import { LearnerPostPoll } from "./learner-post-poll";
import { LearnerAuthorName } from "./learner-author-name";
import {
  LearnerYoutubePicker,
  MAX_POST_VIDEOS,
  withVideo,
} from "./learner-youtube-picker";
import { editedNote } from "@/lib/community-edited";
import { CommunityContentBoundary } from "./community-content-boundary";
import { LearnerRichTextEditor } from "./learner-rich-text-editor";
import {
  communityContentForReaders,
  type MentionedMember,
} from "@/lib/community-mentions";
import {
  commentComposerState,
  communityRestriction,
  composerAcceptsComments,
} from "@/lib/community-moderation";
import {
  CommentsLockedModeratorNote,
  CommentsLockedNotice,
  CommunityRestrictionNotice,
  LearnerModerateMemberDialog,
  type ModerationTarget,
} from "./learner-member-moderation";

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
/** `saved` is set on posts in the spaces the learner can open. */
type CommunityPost = z.infer<typeof communityPostSchema> & { saved?: boolean };
type CommunityComment = z.infer<typeof communityCommentSchema>;
type CommunityPlan = z.infer<typeof communityPaymentPlanSchema>;
type CommunityReaction = z.infer<typeof communityReactionSchema>;

type PostDraft = {
  title: string;
  content: string;
};

type PostableSpace = { id: string; name: string };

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

function communityPagePath(
  path: string,
  cursor?: string | null,
  extra?: Record<string, string | null | undefined>,
) {
  const params = new URLSearchParams({ limit: String(COMMUNITY_PAGE_SIZE) });
  if (cursor) params.set("cursor", cursor);
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value) params.set(key, value);
  }
  return `${path}?${params.toString()}`;
}

/** Which page of a post's comments to load: the first, the next, an earlier one, or the one holding a comment. */
type CommentPageRequest = { cursor?: string | null; before?: string | null; commentId?: string | null };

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
  readOnly = false,
}: {
  reactions: CommunityReaction[];
  onReact: (emoji: string) => void;
  onReply?: () => void;
  repliesCount?: number;
  /** A muted member sees the reactions but can't add their own. */
  readOnly?: boolean;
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
            disabled={readOnly}
            onClick={() => onReact(reaction.emoji)}
          >
            <span aria-hidden="true">{reaction.emoji}</span>
            <span>{reaction.count}</span>
          </Button>
        ))}
      {readOnly ? null : (
        <LearnerReactionPicker emojis={COMMUNITY_REACTION_EMOJIS} onReact={onReact}>
          <SmilePlus className="size-4" aria-hidden="true" />
        </LearnerReactionPicker>
      )}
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
  commentsLocked,
  onToggleCommentsLock,
  onModerate,
}: {
  onEdit?: () => void;
  onDelete?: () => void;
  onReport?: () => void;
  pinned?: boolean;
  /** Moderators only: pin the post to the top of the feed, or unpin it. */
  onTogglePin?: () => void;
  commentsLocked?: boolean;
  /** Moderators only: turn the post's comments off, or back on. */
  onToggleCommentsLock?: () => void;
  /** Moderators only: mute, suspend or ban the author. */
  onModerate?: () => void;
}) {
  const t = useTranslations("community.actions");
  if (
    !onEdit &&
    !onDelete &&
    !onReport &&
    !onTogglePin &&
    !onToggleCommentsLock &&
    !onModerate
  )
    return null;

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
          {onToggleCommentsLock ? (
            <LearnerDropdownMenuItem onSelect={onToggleCommentsLock}>
              {commentsLocked ? (
                <>
                  <MessageSquare className="size-4" /> {t("unlockComments")}
                </>
              ) : (
                <>
                  <MessageSquareOff className="size-4" /> {t("lockComments")}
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
          {onModerate ? (
            <LearnerDropdownMenuItem onSelect={onModerate}>
              <ShieldAlert className="size-4" /> {t("moderate")}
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
    author: { id: string } | null;
  },
  learner: Learner,
) {
  return content.authorId === learner.id || content.author?.id === learner.id;
}

/** A post's or comment's attachments, in the shared sideways-scrolling row. */
function MediaAttachments({
  items,
  onRemove,
  gifUrls,
  videoUrls,
  onRemoveGif,
  onRemoveVideo,
}: {
  items: MediaAttachment[];
  onRemove?: (id: string) => void;
  gifUrls?: readonly string[];
  videoUrls?: readonly string[];
  onRemoveGif?: (url: string) => void;
  onRemoveVideo?: (url: string) => void;
}) {
  return (
    <LearnerPostAttachments
      files={items.map((item) => ({
        id: item.id,
        type: item.type,
        url: item.url,
        thumbnailUrl: item.thumbnailUrl,
        name: item.title || item.fileName,
      }))}
      gifUrls={gifUrls}
      videoUrls={videoUrls}
      onRemoveFile={onRemove}
      onRemoveGif={onRemoveGif}
      onRemoveVideo={onRemoveVideo}
    />
  );
}

export { requestJson } from "@/lib/request-json";

/** Each post's comment box and each reply box keeps a draft of its own. */
function commentDraftKey(postId: string, parentCommentId: string | null) {
  return parentCommentId ? `${postId}:${parentCommentId}` : postId;
}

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
  mentions,
  className,
}: {
  value: string;
  /** Members @mentioned in a post or comment, with their current names. */
  mentions?: readonly MentionedMember[];
  className?: string;
}) {
  const theme = useSchoolThemeStyle();
  const textEditorLabels = useTextEditorLabels();
  const richText = communityContentForReaders(value, mentions);
  if (richText) {
    return (
      <CommunityContentBoundary
        value={value}
        fallback={(text) => <LearnerText2 className={className}>{text}</LearnerText2>}
      >
        <TextRenderer
          json={richText}
          theme={theme}
          className={className}
          labels={textEditorLabels}
        />
      </CommunityContentBoundary>
    );
  }
  return <LearnerText2 className={className}>{value}</LearnerText2>;
}

export function LearnerSpacePost({
  spaceId,
  postId,
  embedded = false,
  onPostRemoved,
  onPostUpdated,
}: {
  spaceId: string;
  postId: string;
  embedded?: boolean;
  /** The post left this space: its author deleted it or moved it elsewhere. */
  onPostRemoved?: () => void;
  /** The post was edited in place, so a feed showing it can update its card. */
  onPostUpdated?: (post: CommunityPost) => void;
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
      onPostRemoved={onPostRemoved}
      onPostUpdated={onPostUpdated}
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
  onPostRemoved,
  onPostUpdated,
}: {
  communityId: string;
  spaceId: string;
  postId: string;
  initialPost: CommunityPost;
  /** Decided by the API for a space post: who moderates depends on the space. */
  canModerateSpace?: boolean;
  spaceName?: string;
  routePath?: string;
  embedded?: boolean;
  onPostRemoved?: () => void;
  onPostUpdated?: (post: CommunityPost) => void;
}) {
  const { learner, checking } = useLearnerSession(
    routePath ??
      `/dashboard/s/${encodeURIComponent(spaceId)}/${encodeURIComponent(postId)}`,
  );
  const router = useRouter();
  const searchParams = useSearchParams();
  const [commentTargetId, setCommentTargetId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : window.location.hash.slice(1) || null,
  );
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
  const tRazorpay = useTranslations("checkout.razorpay");
  const schoolId = useSchoolId();
  const errorText = useLearnerErrorMessage();
  const priceText = usePriceText();
  const untitledMedia = t("media.attachedMedia");
  const [community, setCommunity] = useState<Community | null>(null);
  const [plans, setPlans] = useState<CommunityPlan[]>([]);
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [comments, setComments] = useState<Record<string, CommunityComment[]>>({});
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [replyToCommentId, setReplyToCommentId] = useState<string | null>(null);
  const [subscribedPostIds, setSubscribedPostIds] = useState<Set<string>>(new Set());
  /** Posts the learner saved to read later. */
  const [savedPostIds, setSavedPostIds] = useState<Set<string>>(new Set());
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);
  const commentEditDraftRef = useRef("");
  const [postEditDraft, setPostEditDraft] = useState<PostDraft>({
    title: "",
    content: "",
  });
  const postEditDraftRef = useRef(postEditDraft);
  const postEditMediaIdsRef = useRef<string[]>([]);
  const commentDraftsRef = useRef<Record<string, string>>({});
  const commentMediaRefs = useRef<Record<string, LearnerCommunityMedia[]>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentEditorVersions, setCommentEditorVersions] = useState<
    Record<string, number>
  >({});
  const [postEditMedia, setPostEditMedia] = useState<MediaAttachment[]>([]);
  const [postEditGifs, setPostEditGifs] = useState<string[]>([]);
  const [postEditVideos, setPostEditVideos] = useState<string[]>([]);
  /** Where the post goes on save; the author may move it to a space they can post in. */
  const [postEditSpaceId, setPostEditSpaceId] = useState("");
  const [postableSpaces, setPostableSpaces] = useState<PostableSpace[]>([]);
  const [savingPostEdit, setSavingPostEdit] = useState(false);
  const [commentMedia, setCommentMedia] = useState<
    Record<string, LearnerCommunityMedia[]>
  >({});
  const [reportTarget, setReportTarget] = useState<{
    contentType: "post" | "comment" | "reply";
    contentId: string;
  } | null>(null);
  const [reportReason, setReportReason] = useState("");
  /** Posts and comments this learner reported, so Report isn't offered twice. */
  const [reportedIds, setReportedIds] = useState<ReadonlySet<string>>(new Set());
  const [moderateTarget, setModerateTarget] = useState<ModerationTarget | null>(null);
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
  const [commentNextCursors, setCommentNextCursors] = useState<
    Record<string, string | null>
  >({});
  /** Per post, the cursor for the threads ahead of the loaded ones (after opening a link to a later comment). */
  const [commentPreviousCursors, setCommentPreviousCursors] = useState<
    Record<string, string | null>
  >({});
  const [loadingEarlierCommentsPostId, setLoadingEarlierCommentsPostId] = useState<
    string | null
  >(null);
  /** The linked comment already fetched for, so a missing one isn't asked for again. */
  const linkedCommentRequested = useRef<string | null>(null);
  const [loadingMoreCommentsPostId, setLoadingMoreCommentsPostId] = useState<
    string | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setComments({});
      setCommentNextCursors({});
      setCommentPreviousCursors({});
      setPosts([initialPost]);
      setSubscribedPostIds(initialPost.subscribed ? new Set([initialPost.id]) : new Set());
      setSavedPostIds(initialPost.saved ? new Set([initialPost.id]) : new Set());
    } catch (caught) {
      setError(
        errorText(caught, t("errors.loadCommunity")),
      );
    } finally {
      setLoading(false);
    }
  }, [communityId, initialPost, learner, t]);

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
  const restriction = communityRestriction(community?.membership);
  // A muted member reads along: no comments, replies or reactions.
  const muted = restriction?.kind === "muted";
  // A post with comments turned off keeps its comments but takes no new ones
  // from members; whoever may turn them off can still write there.
  const composerFor = (post: CommunityPost) =>
    commentComposerState({
      muted,
      commentsLocked: post.commentsLocked,
      canModerate: Boolean(canModerate),
    });
  /** The author a moderator may act on: another learner with a profile. */
  function moderationTargetFor(content: {
    authorId: string | null;
    author: CommunityPost["author"];
  }): ModerationTarget | null {
    if (!canModerate || !community || !content.author?.profileId) return null;
    if (content.author.kind !== "learner" || isOwnedByLearner(content, learner!)) {
      return null;
    }
    return { profileId: content.author.profileId, name: content.author.name };
  }
  function moderateAction(content: {
    authorId: string | null;
    author: CommunityPost["author"];
  }) {
    const target = moderationTargetFor(content);
    return target ? () => setModerateTarget(target) : undefined;
  }
  function updatePostEditContent(value: string) {
    const next = { ...postEditDraftRef.current, content: value };
    postEditDraftRef.current = next;
    setPostEditDraft(next);
  }

  function selectPostEditMedia(selected: SelectedMedia<LearnerCommunityMedia>) {
    if (!selected.media) {
      toast.error(t("media.selectFirst"));
      return;
    }
    const media = selected.media;
    const nextIds = [
      ...postEditMediaIdsRef.current.filter((id) => id !== media.id),
      media.id,
    ];
    if (nextIds.length > 10) {
      toast.error(t("media.discussionLimit", { max: 10 }));
      return;
    }
    postEditMediaIdsRef.current = nextIds;
    setPostEditMedia((current) => [
      ...current.filter((item) => item.id !== media.id),
      selectedMediaToAttachment(media, untitledMedia),
    ]);
  }

  function removePostEditMedia(id: string) {
    postEditMediaIdsRef.current = postEditMediaIdsRef.current.filter(
      (mediaId) => mediaId !== id,
    );
    setPostEditMedia((current) => current.filter((media) => media.id !== id));
  }

  function updateCommentMedia(draftKey: string, next: LearnerCommunityMedia[]) {
    commentMediaRefs.current = { ...commentMediaRefs.current, [draftKey]: next };
    setCommentMedia(commentMediaRefs.current);
  }

  function updateCommentDraft(draftKey: string, value: string) {
    commentDraftsRef.current = { ...commentDraftsRef.current, [draftKey]: value };
    setCommentDrafts(commentDraftsRef.current);
  }

  function resetCommentEditor(draftKey: string) {
    updateCommentDraft(draftKey, "");
    setCommentEditorVersions((current) => ({
      ...current,
      [draftKey]: (current[draftKey] ?? 0) + 1,
    }));
  }

  function toggleReplyTarget(commentId: string) {
    setReplyToCommentId((current) => (current === commentId ? null : commentId));
  }

  function selectCommentMedia(
    draftKey: string,
    selected: SelectedMedia<LearnerCommunityMedia>,
  ) {
    if (!selected.media) {
      toast.error(t("media.selectFirst"));
      return;
    }
    const current = commentMediaRefs.current[draftKey] ?? [];
    const next = [
      ...current.filter((item) => item.id !== selected.media?.id),
      selected.media,
    ];
    if (next.length > 10) {
      toast.error(t("media.commentLimit", { max: 10 }));
      return;
    }
    updateCommentMedia(draftKey, next);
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
    if (!isFree && plan.trialDays) {
      void trialCheckout(plan);
      return;
    }
    void checkout(plan, "");
  }

  /**
   * A plan with a free trial goes through the checkout page, which shows the
   * trial's terms, the first charge date, and whether the learner's trial is
   * still available, before the provider takes over.
   */
  async function trialCheckout(plan: CommunityPlan) {
    if (!community || joining) return;
    setJoining(true);
    try {
      const session = await requestJson<{ id?: unknown }>(
        publicApiPath(schoolId, "/checkout-sessions"),
        {
          method: "POST",
          body: JSON.stringify({ communityId: community.id, planId: plan.id }),
        },
      );
      if (typeof session.id !== "string" || !session.id) {
        throw new Error(t("errors.join"));
      }
      window.location.assign(`/checkout?session=${encodeURIComponent(session.id)}`);
    } catch (caught) {
      toast.error(errorText(caught, t("errors.join")));
      setJoining(false);
    }
  }

  async function checkout(plan: CommunityPlan, reason = "") {
    if (!community || joining) return;
    setJoining(true);
    try {
      const checkout = await requestJson<{
        checkoutUrl: string | null;
        checkoutData?: {
          provider: "stripe" | "razorpay";
          publicKey?: string;
          orderId?: string;
          subscriptionId?: string;
          customerEmail?: string;
          customerName?: string;
          notes?: Record<string, string>;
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
            notes: checkout.checkoutData.notes,
          },
          name: community.name,
          description: plan.name,
          text: {
            loadFailed: tRazorpay("loadFailed"),
            misconfigured: tRazorpay("misconfigured"),
            unavailable: tRazorpay("unavailable"),
          },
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
      toast.error(
        errorText(caught, t("errors.join")),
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

  const loadComments = useCallback(async (postId: string, page: CommentPageRequest = {}) => {
    setError(null);
    try {
      const body = await requestJson<{
        items: CommunityComment[];
        nextCursor: string | null;
        previousCursor?: string | null;
      }>(
        communityPagePath(
          `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/comments`,
          page.cursor,
          { before: page.before, commentId: page.commentId },
        ),
      );
      const mode = page.cursor ? "after" : page.before ? "before" : "replace";
      setComments((current) => ({
        ...current,
        [postId]: mergeCommentPage(current[postId] ?? [], body.items, mode),
      }));
      // An earlier page keeps the loaded pages' next cursor; a later one
      // keeps their previous cursor.
      if (mode !== "before") {
        setCommentNextCursors((current) => ({ ...current, [postId]: body.nextCursor }));
      }
      if (mode !== "after") {
        setCommentPreviousCursors((current) => ({
          ...current,
          [postId]: body.previousCursor ?? null,
        }));
      }
      setExpandedPostId(postId);
    } catch (caught) {
      const message = errorText(caught, t("errors.loadComments"));
      // "Load more" sits far below the page's own error line.
      if (page.cursor || page.before) toast.error(message);
      else setError(message);
    }
  }, [t]);

  useEffect(() => {
    if (!requestedPostId || !activeMember || expandedPostId === requestedPostId) return;
    const visiblePost = posts.find((post) => post.id === requestedPostId);
    if (visiblePost) {
      // A link to one comment opens the page holding it, however far down.
      const linked = commentIdFromHash(window.location.hash);
      linkedCommentRequested.current = linked;
      void loadComments(visiblePost.id, { commentId: linked });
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
            errorText(caught, t("errors.loadDiscussion")),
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

  // A link to a comment that isn't loaded (the hash changed on this page)
  // loads the page holding it.
  useEffect(() => {
    if (!commentTargetId || !requestedPostId || expandedPostId !== requestedPostId)
      return;
    const loaded = comments[requestedPostId];
    if (!loaded || loaded.some((comment) => comment.id === commentTargetId)) return;
    if (linkedCommentRequested.current === commentTargetId) return;
    linkedCommentRequested.current = commentTargetId;
    void loadComments(requestedPostId, { commentId: commentTargetId });
  }, [comments, commentTargetId, expandedPostId, loadComments, requestedPostId]);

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
      await loadComments(postId, { cursor });
    } catch {
      // loadComments reports the request error itself.
    } finally {
      setLoadingMoreCommentsPostId(null);
    }
  }

  async function loadEarlierComments(postId: string) {
    const before = commentPreviousCursors[postId];
    if (!before || loadingEarlierCommentsPostId) return;
    setLoadingEarlierCommentsPostId(postId);
    try {
      await loadComments(postId, { before });
    } finally {
      setLoadingEarlierCommentsPostId(null);
    }
  }

  async function createComment(postId: string, parentCommentId: string | null) {
    const draftKey = commentDraftKey(postId, parentCommentId);
    const draft = commentDraftsRef.current[draftKey]?.trim() ?? "";
    if (!communityDescriptionHasContent(draft) || busy) return;
    setBusy(true);
    try {
      assertCommunityContentFits(draft);
      const created = await requestJson<CommunityComment>(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}/comments`,
        {
          method: "POST",
          body: JSON.stringify({
            content: draft,
            parentCommentId,
            mediaIds: (commentMediaRefs.current[draftKey] ?? []).map((media) => media.id),
          }),
        },
      );
      resetCommentEditor(draftKey);
      updateCommentMedia(draftKey, []);
      announceCommunityActivity();
      setReplyToCommentId((current) => (current === parentCommentId ? null : current));
      // Shown in place (a reply under its comment), with no reload: on a long
      // thread the first page wouldn't hold it.
      setComments((current) => ({
        ...current,
        [postId]: insertComment(current[postId] ?? [], created),
      }));
      setPosts((current) =>
        current.map((post) =>
          post.id === postId
            ? { ...post, commentsCount: post.commentsCount + 1 }
            : post,
        ),
      );
    } catch (caught) {
      toast.error(
        errorText(caught, t("errors.addComment")),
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
      announceCommunityActivity();
    } catch (caught) {
      toast.error(
        errorText(caught, t("errors.reactPost")),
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
      announceCommunityActivity();
    } catch (caught) {
      toast.error(
        errorText(caught, t("errors.reactComment")),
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
      toast.error(
        errorText(caught, t("errors.updateNotifications")),
      );
    }
  }

  async function toggleSaved(postId: string) {
    const save = !savedPostIds.has(postId);
    const request = savePostRequest(postId, save);
    try {
      await requestJson(request.path, { method: request.method });
      setSavedPostIds((current) => {
        const next = new Set(current);
        if (save) next.add(postId);
        else next.delete(postId);
        return next;
      });
      toast.success(save ? t("toasts.postSaved") : t("toasts.postUnsaved"));
    } catch (caught) {
      toast.error(errorText(caught, t("errors.savePost")));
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
      setReportedIds((current) => new Set(current).add(reportTarget.contentId));
      toast.success(t("toasts.reported"));
    } catch (caught) {
      if (caught instanceof RequestError && caught.reason === "report_exists") {
        setReportTarget(null);
        setReportReason("");
        setReportedIds((current) => new Set(current).add(reportTarget.contentId));
        toast.info(errorText(caught));
        return;
      }
      toast.error(
        errorText(caught, t("errors.report")),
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
      toast.success(t("toasts.postDeleted"));
      // The post page has nothing left to show; go back to the space's feed.
      if (onPostRemoved) onPostRemoved();
      else router.push(spaceFeedPath);
    } catch (caught) {
      toast.error(
        errorText(caught, t("errors.deletePost")),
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
      setComments((current) => ({
        ...current,
        [postId]: removeComment(current[postId] ?? [], commentId, new Date().toISOString()),
      }));
    } catch (caught) {
      toast.error(
        errorText(caught, t("errors.deleteComment")),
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
      assertCommunityContentFits(content);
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
      toast.error(
        errorText(caught, t("errors.updateComment")),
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
    const draft = { title: post.title, content: post.content };
    postEditDraftRef.current = draft;
    postEditMediaIdsRef.current = post.media.map((media) => media.id);
    setPostEditMedia(post.media.map(communityMediaToAttachment));
    setPostEditGifs(post.gifUrls);
    setPostEditVideos(post.videoUrls);
    setPostEditDraft(draft);
    setPostEditSpaceId(post.spaceId ?? spaceId);
    setEditingPostId(post.id);
    void loadPostableSpaces();
  }

  async function loadPostableSpaces() {
    try {
      const body = await requestJson<{
        items: Array<{ id: string; name: string; canPost?: boolean }>;
      }>("/api/v1/learner/spaces");
      const spaces = body.items
        .filter((space) => space.canPost === true)
        .map((space) => ({ id: space.id, name: space.name }));
      // Keep the post's own space selectable even if posting there has closed.
      const current = body.items.find((space) => space.id === spaceId);
      if (current && !spaces.some((space) => space.id === spaceId)) {
        spaces.unshift({ id: current.id, name: current.name });
      }
      setPostableSpaces(spaces);
    } catch (caught) {
      toast.error(errorText(caught, t("errors.loadSpaces")));
    }
  }

  async function savePostEdit(postId: string) {
    const draft = postEditDraftRef.current;
    if (!draft.title.trim() || !communityDescriptionHasContent(draft.content)) return;
    if (savingPostEdit) return;
    const original = posts.find((post) => post.id === postId);
    const currentSpaceId = original?.spaceId ?? spaceId;
    const moveTo =
      postEditSpaceId && postEditSpaceId !== currentSpaceId ? postEditSpaceId : null;
    setSavingPostEdit(true);
    try {
      assertCommunityContentFits(draft.content);
      const updated = await requestJson<CommunityPost>(
        `/api/v1/learner/community-posts/${encodeURIComponent(postId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            ...draft,
            mediaIds: postEditMediaIdsRef.current,
            gifUrls: postEditGifs,
            videoUrls: postEditVideos,
            ...(moveTo ? { spaceId: moveTo } : {}),
          }),
        },
      );
      if (moveTo && updated.spaceId && updated.spaceId !== spaceId) {
        const space = postableSpaces.find((item) => item.id === updated.spaceId);
        toast.success(t("toasts.postMoved", { space: space?.name ?? "" }));
        setEditingPostId(null);
        // This space no longer has the post; open it where it now lives.
        if (onPostRemoved) onPostRemoved();
        else
          router.replace(
            `/dashboard/s/${encodeURIComponent(updated.spaceId)}/${encodeURIComponent(updated.id)}`,
          );
        return;
      }
      toast.success(t("toasts.postUpdated"));
      onPostUpdated?.(updated);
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
      toast.error(
        errorText(caught, t("errors.updatePost")),
      );
    } finally {
      setSavingPostEdit(false);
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
      toast.error(
        errorText(caught, t("errors.pinPost")),
      );
    }
  }

  async function toggleCommentsLock(post: CommunityPost) {
    try {
      const updated = await requestJson<CommunityPost>(
        `/api/v1/learner/community-posts/${encodeURIComponent(post.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ commentsLocked: !post.commentsLocked }),
        },
      );
      setPosts((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      if (updated.commentsLocked) setReplyToCommentId(null);
    } catch (caught) {
      toast.error(errorText(caught, t("errors.lockComments")));
    }
  }

  function commentComposer(targetPostId: string, parentCommentId: string | null) {
    const isReply = Boolean(parentCommentId);
    const draftKey = commentDraftKey(targetPostId, parentCommentId);
    return (
      <div className="grid gap-3">
        <MediaAttachments
          items={(commentMedia[draftKey] ?? []).map((media) =>
            selectedMediaToAttachment(media, untitledMedia),
          )}
          onRemove={(id) =>
            updateCommentMedia(
              draftKey,
              (commentMediaRefs.current[draftKey] ?? []).filter(
                (media) => media.id !== id,
              ),
            )
          }
        />
        <LearnerRichTextEditor
          key={`${draftKey}-${commentEditorVersions[draftKey] ?? 0}`}
          // Sending empties the box, so nothing may be typed meanwhile.
          editable={!busy}
          initialContent={communityEditorContent(commentDrafts[draftKey] ?? "")}
          onChange={(document) =>
            updateCommentDraft(draftKey, JSON.stringify(document))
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
            onSelect={(selected) => selectCommentMedia(draftKey, selected)}
          >
            <Button type="button" variant="outline" size="sm" disabled={busy}>
              <Paperclip className="size-4" /> {t("media.attach")}
            </Button>
          </MediaUploadDialog>
          {isReply ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                resetCommentEditor(draftKey);
                updateCommentMedia(draftKey, []);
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
              busy || !communityDescriptionHasContent(commentDrafts[draftKey] ?? "")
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
          {!loading && community && restriction && restriction.kind !== "muted" ? (
            <CommunityRestrictionNotice restriction={restriction} community={community.name} />
          ) : null}
          {!loading && community && !activeMember && !restriction ? (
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
                                  {formatPlanPrice(plan, { text: priceText })}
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
              <section className="grid gap-4" aria-label={t("feed.discussionsLabel")}>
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
                              <LearnerAuthorName profileId={post.author?.profileId}>
                                {post.author?.name ??
                                  (post.authorKind === "admin"
                                    ? t("feed.admin")
                                    : t("feed.member"))}
                              </LearnerAuthorName>
                            </LearnerText2>
                            <LearnerText2 className="text-sm text-muted-foreground">
                              <CreatedDate value={post.createdAt} />
                              <EditedNote editedAt={post.editedAt} />
                              {spaceName ? ` · ${spaceName}` : null}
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
                          {post.commentsLocked === true ? (
                            <MessageSquareOff
                              className="size-4 text-muted-foreground"
                              aria-label={t("feed.commentsLocked")}
                            />
                          ) : null}
                          {postId ? (
                            <PostActionsMenu
                              onReport={
                                isOwnedByLearner(post, learner) ||
                                reportedIds.has(post.id)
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
                              commentsLocked={post.commentsLocked === true}
                              onToggleCommentsLock={
                                canModerate
                                  ? () => void toggleCommentsLock(post)
                                  : undefined
                              }
                              onModerate={moderateAction(post)}
                            />
                          ) : null}
                          {editingPostId === post.id ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={savingPostEdit}
                              onClick={() => void savePostEdit(post.id)}
                            >
                              {savingPostEdit ? t("feed.saving") : tc("save")}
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
                          {postableSpaces.length > 1 ? (
                            <LearnerSelect
                              value={postEditSpaceId || undefined}
                              onValueChange={setPostEditSpaceId}
                              aria-label={t("feed.moveToSpace")}
                            >
                              <LearnerSelectTrigger
                                className="h-9 w-56"
                                aria-label={t("feed.moveToSpace")}
                              >
                                <LearnerSelectValue placeholder={t("feed.moveToSpace")} />
                              </LearnerSelectTrigger>
                              <LearnerSelectContent>
                                {postableSpaces.map((space) => (
                                  <LearnerSelectItem key={space.id} value={space.id}>
                                    {space.name}
                                  </LearnerSelectItem>
                                ))}
                              </LearnerSelectContent>
                            </LearnerSelect>
                          ) : null}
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
                            gifUrls={postEditGifs}
                            onRemoveGif={(url) =>
                              setPostEditGifs((current) =>
                                current.filter((item) => item !== url),
                              )
                            }
                            videoUrls={postEditVideos}
                            onRemoveVideo={(url) =>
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
                          mentions={post.mentions}
                          className="text-sm leading-6 text-muted-foreground"
                        />
                      )}
                      {editingPostId === post.id ? null : (
                        <MediaAttachments
                          items={post.media.map(communityMediaToAttachment)}
                          gifUrls={post.gifUrls}
                          videoUrls={post.videoUrls}
                        />
                      )}
                      {post.poll ? (
                        <LearnerPostPoll
                          postId={post.id}
                          title={post.title}
                          poll={post.poll}
                          onChange={(poll) => {
                            const updated = { ...post, poll };
                            setPosts((current) =>
                              current.map((item) => (item.id === post.id ? updated : item)),
                            );
                            onPostUpdated?.(updated);
                          }}
                        />
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                        <CommunityReactionsBar
                          reactions={post.reactions}
                          onReact={(emoji) => void toggleReaction(post.id, emoji)}
                          onReply={muted ? undefined : () => openPostReply(post.id)}
                          repliesCount={post.commentsCount}
                          readOnly={muted}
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
                        <Button
                          type="button"
                          size="sm"
                          variant={savedPostIds.has(post.id) ? "secondary" : "ghost"}
                          aria-pressed={savedPostIds.has(post.id)}
                          onClick={() => void toggleSaved(post.id)}
                        >
                          {savedPostIds.has(post.id) ? (
                            <BookmarkCheck className="size-4" aria-hidden="true" />
                          ) : (
                            <Bookmark className="size-4" aria-hidden="true" />
                          )}{" "}
                          {savedPostIds.has(post.id) ? t("feed.saved") : t("feed.save")}
                        </Button>
                      </div>
                      {expandedPostId === post.id ? (
                        <div className="grid gap-4 border-t pt-4">
                          {commentPreviousCursors[post.id] ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={loadingEarlierCommentsPostId === post.id}
                              onClick={() => void loadEarlierComments(post.id)}
                            >
                              {loadingEarlierCommentsPostId === post.id ? (
                                <CourseLitLoadingIcon size={14} />
                              ) : (
                                t("feed.loadEarlierComments")
                              )}
                            </Button>
                          ) : null}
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
                                        <LearnerAuthorName
                                          profileId={comment.author?.profileId}
                                        >
                                          {comment.author?.name ??
                                            (comment.authorKind === "admin"
                                              ? t("feed.admin")
                                              : t("feed.member"))}
                                        </LearnerAuthorName>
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
                                          !isOwnedByLearner(comment, learner) &&
                                          !reportedIds.has(comment.id)
                                            ? () => reportComment(comment)
                                            : undefined
                                        }
                                        onModerate={moderateAction(comment)}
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
                                            editable={!savingCommentEdit}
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
                                        <CommunityDescription
                                          value={comment.content}
                                          mentions={comment.mentions}
                                        />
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
                                        onReply={
                                          composerAcceptsComments(composerFor(post))
                                            ? () => toggleReplyTarget(comment.id)
                                            : undefined
                                        }
                                        readOnly={muted}
                                      />
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                              {replyToCommentId === comment.id &&
                              composerAcceptsComments(composerFor(post))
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
                          {composerFor(post) === "muted" ? (
                            <CommunityRestrictionNotice
                              restriction={restriction}
                              community={community?.name ?? ""}
                            />
                          ) : composerFor(post) === "locked" ? (
                            <CommentsLockedNotice />
                          ) : !replyToCommentId ? (
                            <>
                              {composerFor(post) === "lockedModerator" ? (
                                <CommentsLockedModeratorNote />
                              ) : null}
                              {commentComposer(post.id, null)}
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </PageCardContent>
                  </PageCard>
                ))}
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
        <LearnerModerateMemberDialog
          communityId={communityId}
          target={moderateTarget}
          onClose={() => setModerateTarget(null)}
          onDone={({ target, removedPosts, removedComments }) => {
            if (removedPosts + removedComments === 0) return;
            // This discussion went with the author's other posts.
            if (removedPosts > 0 && focusedPost?.author?.profileId === target.profileId) {
              router.push(spaceFeedPath);
              return;
            }
            if (expandedPostId) void loadComments(expandedPostId);
          }}
        />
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
