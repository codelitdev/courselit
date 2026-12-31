"use client";

import {
  DIRECT_MESSAGE_THREAD_POLL_MS,
  directMessagePreview,
} from "@courselit/api-contract/direct-messages";
import { TextRenderer } from "@frontlit/text-editor";
import { ArrowLeft, Ban, EllipsisVertical, Flag, Send, UserRound } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { LearnerConversationItem } from "@/components/communities/learner-messages";
import { CommunityContentBoundary } from "@/components/communities/community-content-boundary";
import { LearnerRichTextEditor } from "@/components/communities/learner-rich-text-editor";
import { refreshLearnerUnreadMessages } from "@/components/communities/use-learner-unread-messages";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { useTextEditorLabels } from "@/components/frontlit-labels";
import {
  LearnerActionMenu,
  LearnerAlertDialog,
  LearnerAlertDialogAction,
  LearnerAlertDialogCancel,
  LearnerAlertDialogContent,
  LearnerAlertDialogDescription,
  LearnerAlertDialogFooter,
  LearnerAlertDialogHeader,
  LearnerAlertDialogTitle,
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerDialog,
  LearnerDialogContent,
  LearnerDialogDescription,
  LearnerDialogFooter,
  LearnerDialogHeader,
  LearnerDialogTitle,
  LearnerDropdownMenuItem,
  LearnerHeader2,
  LearnerLink,
  LearnerText2,
  LearnerTextarea,
} from "@/components/themed-page-builder";
import { toast } from "@/components/themed-sonner";
import { memberInitials, memberProfileHref } from "@/lib/community-directory";
import { assertCommunityContentFits } from "@/lib/community-content";
import { communityContentForReaders } from "@/lib/community-mentions";
import {
  blockMemberRequest,
  conversationMessagesPath,
  conversationPath,
  conversationReadPath,
  type DirectMessage,
  mergeMessages,
  reportDirectMessagePath,
} from "@/lib/direct-messages";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { RequestError, requestJson } from "@/lib/request-json";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

const PAGE_SIZE = 30;

type MessagePage = { items: DirectMessage[]; nextCursor: string | null };

/**
 * One direct conversation (#988): the messages, oldest first, with a box to
 * write in when the learner may, and Report and Block. New messages are
 * picked up by polling while the page is open.
 */
export function LearnerConversation({ conversationId }: { conversationId: string }) {
  const t = useTranslations("community.directMessages");
  const tCommon = useTranslations("common");
  const errorText = useLearnerErrorMessage();
  const [conversation, setConversation] = useState<LearnerConversationItem | null>(
    null,
  );
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<"missing" | "error" | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [editorVersion, setEditorVersion] = useState(0);
  const [sending, setSending] = useState(false);
  const [reportTarget, setReportTarget] = useState<DirectMessage | null>(null);
  const [reportReason, setReportReason] = useState("");
  const [reportedIds, setReportedIds] = useState<ReadonlySet<string>>(new Set());
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const newestRef = useRef<string | null>(null);

  const markRead = useCallback(async () => {
    try {
      await requestJson(conversationReadPath(conversationId), { method: "POST" });
      setConversation((current) =>
        current ? { ...current, unreadCount: 0 } : current,
      );
      void refreshLearnerUnreadMessages();
    } catch {
      // Reading still works; the unread count catches up on the next poll.
    }
  }, [conversationId]);

  /** The newest page and the conversation's state; merged into what is shown. */
  const refresh = useCallback(async () => {
    const [details, page] = await Promise.all([
      requestJson<LearnerConversationItem>(conversationPath(conversationId)),
      requestJson<MessagePage>(
        conversationMessagesPath(conversationId, { limit: PAGE_SIZE }),
      ),
    ]);
    setConversation(details);
    setMessages((current) => mergeMessages(current, page.items));
    return { details, page };
  }, [conversationId]);

  useEffect(() => {
    void attempt; // Retrying loads the conversation again.
    let active = true;
    setUnavailable(null);
    setMessages([]);
    newestRef.current = null;
    void refresh()
      .then(({ details, page }) => {
        if (!active) return;
        setOlderCursor(page.nextCursor);
        if (details.unreadCount > 0) void markRead();
      })
      .catch((caught) => {
        if (!active) return;
        const status = caught instanceof RequestError ? caught.status : 0;
        setUnavailable(status === 403 || status === 404 ? "missing" : "error");
      });
    return () => {
      active = false;
    };
  }, [attempt, markRead, refresh]);

  // Look for new messages while the page is open and visible.
  useEffect(() => {
    if (unavailable) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refresh()
        .then(({ details }) => {
          if (details.unreadCount > 0) void markRead();
        })
        .catch(() => {
          // A failed poll is retried on the next tick.
        });
    }, DIRECT_MESSAGE_THREAD_POLL_MS);
    return () => clearInterval(timer);
  }, [markRead, refresh, unavailable]);

  // Keep the newest message in view when one arrives.
  const newest = messages.at(-1)?.id ?? null;
  useEffect(() => {
    if (!newest || newest === newestRef.current) return;
    newestRef.current = newest;
    endRef.current?.scrollIntoView({ block: "end" });
  }, [newest]);

  async function loadOlder() {
    if (!olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await requestJson<MessagePage>(
        conversationMessagesPath(conversationId, {
          limit: PAGE_SIZE,
          cursor: olderCursor,
        }),
      );
      setMessages((current) => mergeMessages(current, page.items));
      setOlderCursor(page.nextCursor);
    } catch (caught) {
      toast.error(errorText(caught, t("threadLoadError")));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function send() {
    const content = draft.trim();
    if (!content || !directMessagePreview(content) || sending) return;
    setSending(true);
    try {
      assertCommunityContentFits(content);
      const message = await requestJson<DirectMessage>(
        conversationMessagesPath(conversationId),
        { method: "POST", body: JSON.stringify({ content }) },
      );
      setMessages((current) => mergeMessages(current, [message]));
      setDraft("");
      setEditorVersion((value) => value + 1);
      void refresh().catch(() => undefined);
    } catch (caught) {
      toast.error(errorText(caught, t("sendError")));
      // The reason may have changed (blocked, muted, messages turned off).
      void refresh().catch(() => undefined);
    } finally {
      setSending(false);
    }
  }

  async function submitReport() {
    const target = reportTarget;
    const reason = reportReason.trim();
    if (!target || !reason) return;
    try {
      await requestJson(reportDirectMessagePath(target.id), {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      toast.success(t("reportSent"));
    } catch (caught) {
      if (!(caught instanceof RequestError && caught.reason === "report_exists")) {
        toast.error(errorText(caught, t("reportError")));
        return;
      }
    }
    setReportedIds((current) => new Set(current).add(target.id));
    setReportTarget(null);
    setReportReason("");
  }

  async function setBlocked(block: boolean) {
    if (!conversation) return;
    const request = blockMemberRequest(conversation.member.id, block);
    try {
      await requestJson(request.path, { method: request.method });
      toast.success(
        t(block ? "blocked" : "unblocked", { name: conversation.member.name }),
      );
      await refresh();
    } catch (caught) {
      toast.error(errorText(caught, t("blockError")));
    } finally {
      setConfirmBlock(false);
    }
  }

  const back = (
    <div>
      <LearnerLink
        href="/dashboard/messages"
        className="inline-flex items-center gap-1"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("back")}
      </LearnerLink>
    </div>
  );

  if (unavailable) {
    return (
      <div className="mx-auto grid w-full max-w-3xl gap-4">
        {back}
        <LearnerCard>
          <LearnerCardContent className="grid justify-items-start gap-3">
            <LearnerText2 className="text-muted-foreground" role="alert">
              {unavailable === "missing" ? t("notFound") : t("threadLoadError")}
            </LearnerText2>
            {unavailable === "error" ? (
              <LearnerButton
                variant="outline"
                onClick={() => setAttempt((value) => value + 1)}
              >
                {t("retry")}
              </LearnerButton>
            ) : null}
          </LearnerCardContent>
        </LearnerCard>
      </div>
    );
  }
  if (!conversation) return <CourseLitLoading label={t("threadLoading")} />;

  const { member } = conversation;
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-5">
      {back}
      <LearnerCard>
        <LearnerCardContent className="flex items-center gap-4">
          <MemberAvatar name={member.name} imageUrl={member.imageUrl} />
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <LearnerHeader2 className="truncate">{member.name}</LearnerHeader2>
              {member.team ? (
                <LearnerBadge variant="secondary">{t("team")}</LearnerBadge>
              ) : null}
            </div>
          </div>
          <LearnerActionMenu
            label={t("actions")}
            menu={
              <>
                {member.profileVisible ? (
                  <LearnerDropdownMenuItem asChild>
                    <Link href={memberProfileHref(member.id)}>
                      <UserRound className="size-4" />
                      <LearnerText2 component="span">{t("viewProfile")}</LearnerText2>
                    </Link>
                  </LearnerDropdownMenuItem>
                ) : null}
                {conversation.blockedByMe ? (
                  <LearnerDropdownMenuItem onSelect={() => void setBlocked(false)}>
                    <Ban className="size-4" /> {t("unblock")}
                  </LearnerDropdownMenuItem>
                ) : (
                  <LearnerDropdownMenuItem onSelect={() => setConfirmBlock(true)}>
                    <Ban className="size-4" /> {t("block")}
                  </LearnerDropdownMenuItem>
                )}
              </>
            }
          >
            <EllipsisVertical className="size-4" />
          </LearnerActionMenu>
        </LearnerCardContent>
      </LearnerCard>

      <section className="grid gap-3" aria-label={t("title")}>
        {olderCursor ? (
          <LearnerButton
            type="button"
            variant="outline"
            className="justify-self-center"
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
          >
            {loadingOlder ? <CourseLitLoadingIcon size={14} /> : t("loadEarlier")}
          </LearnerButton>
        ) : null}
        {messages.length === 0 ? (
          <LearnerText2 className="text-center text-muted-foreground">
            {t("startHint", { name: member.name })}
          </LearnerText2>
        ) : (
          <ol className="grid gap-3">
            {messages.map((message) => (
              <li
                key={message.id}
                className={`flex ${message.fromMe ? "justify-end" : "justify-start"}`}
              >
                <MessageBubble
                  message={message}
                  reported={reportedIds.has(message.id)}
                  onReport={() => {
                    setReportTarget(message);
                    setReportReason("");
                  }}
                />
              </li>
            ))}
          </ol>
        )}
        <div ref={endRef} />
      </section>

      {conversation.canSend ? (
        <div className="grid gap-3">
          <LearnerRichTextEditor
            key={`${conversationId}-${editorVersion}`}
            initialContent=""
            // Sending empties the box, so nothing may be typed meanwhile.
            editable={!sending}
            mentions={false}
            onChange={(document) => setDraft(JSON.stringify(document))}
            placeholder={t("placeholder")}
            showToolbar={false}
            className="rounded-md border bg-background"
            editorClassName="min-h-[80px]"
          />
          <div className="flex justify-end">
            <LearnerButton
              type="button"
              disabled={sending || !directMessagePreview(draft)}
              onClick={() => void send()}
            >
              {sending ? (
                <CourseLitLoadingIcon size={14} />
              ) : (
                <Send className="size-4" />
              )}{" "}
              {t("send")}
            </LearnerButton>
          </div>
        </div>
      ) : conversation.cannotSendReason ? (
        <LearnerCard>
          <LearnerCardContent className="grid justify-items-start gap-3">
            <LearnerText2 className="text-muted-foreground" role="status">
              {t(`cannotSend.${conversation.cannotSendReason}`, { name: member.name })}
            </LearnerText2>
            {conversation.blockedByMe ? (
              <LearnerButton variant="outline" onClick={() => void setBlocked(false)}>
                {t("unblock")}
              </LearnerButton>
            ) : null}
          </LearnerCardContent>
        </LearnerCard>
      ) : null}

      <LearnerDialog
        open={Boolean(reportTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setReportTarget(null);
            setReportReason("");
          }
        }}
      >
        <LearnerDialogContent>
          <LearnerDialogHeader>
            <LearnerDialogTitle>{t("reportTitle")}</LearnerDialogTitle>
            <LearnerDialogDescription>
              {t("reportDescription")}
            </LearnerDialogDescription>
          </LearnerDialogHeader>
          <LearnerTextarea
            value={reportReason}
            onChange={(event) => setReportReason(event.target.value)}
            placeholder={t("reportPlaceholder")}
            aria-label={t("reportLabel")}
            rows={4}
            maxLength={2000}
            className="w-full resize-y"
          />
          <LearnerDialogFooter>
            <LearnerButton
              type="button"
              variant="destructive"
              disabled={!reportReason.trim()}
              onClick={() => void submitReport()}
            >
              {t("reportSubmit")}
            </LearnerButton>
          </LearnerDialogFooter>
        </LearnerDialogContent>
      </LearnerDialog>

      <LearnerAlertDialog open={confirmBlock} onOpenChange={setConfirmBlock}>
        <LearnerAlertDialogContent>
          <LearnerAlertDialogHeader>
            <LearnerAlertDialogTitle>
              {t("blockTitle", { name: member.name })}
            </LearnerAlertDialogTitle>
            <LearnerAlertDialogDescription>
              {t("blockDescription", { name: member.name })}
            </LearnerAlertDialogDescription>
          </LearnerAlertDialogHeader>
          <LearnerAlertDialogFooter>
            <LearnerAlertDialogCancel asChild>
              <LearnerButton type="button" variant="outline">
                {tCommon("cancel")}
              </LearnerButton>
            </LearnerAlertDialogCancel>
            <LearnerAlertDialogAction asChild>
              <LearnerButton
                type="button"
                variant="destructive"
                onClick={() => void setBlocked(true)}
              >
                {t("block")}
              </LearnerButton>
            </LearnerAlertDialogAction>
          </LearnerAlertDialogFooter>
        </LearnerAlertDialogContent>
      </LearnerAlertDialog>
    </div>
  );
}

function MemberAvatar({ name, imageUrl }: { name: string; imageUrl: string | null }) {
  const tDirectory = useTranslations("community.directory");
  return (
    <LearnerAvatar className="size-11 shrink-0">
      {imageUrl ? (
        <LearnerAvatarImage src={imageUrl} alt={tDirectory("photoAlt", { name })} />
      ) : null}
      <LearnerAvatarFallback>{memberInitials(name)}</LearnerAvatarFallback>
    </LearnerAvatar>
  );
}

function MessageBubble({
  message,
  reported,
  onReport,
}: {
  message: DirectMessage;
  reported: boolean;
  onReport: () => void;
}) {
  const t = useTranslations("community.directMessages");
  const format = useFormatter();
  const theme = useSchoolThemeStyle();
  const labels = useTextEditorLabels();
  const richText = message.removed
    ? null
    : communityContentForReaders(message.content, [], { textOnly: true });
  return (
    <LearnerCard className="max-w-[85%]">
      <LearnerCardContent className="grid gap-1 px-4 py-3">
        {message.removed ? (
          <LearnerText2 className="italic text-muted-foreground">
            {t("removed")}
          </LearnerText2>
        ) : richText ? (
          <CommunityContentBoundary
            value={message.content}
            fallback={(text) => (
              <LearnerText2 className="whitespace-pre-wrap break-words">{text}</LearnerText2>
            )}
          >
            <TextRenderer
              json={richText}
              theme={theme}
              labels={labels}
              className="break-words"
            />
          </CommunityContentBoundary>
        ) : (
          <LearnerText2 className="whitespace-pre-wrap break-words">
            {message.content}
          </LearnerText2>
        )}
        <div className="flex items-center justify-end gap-2">
          <LearnerText2 component="span" className="text-xs text-muted-foreground">
            <time dateTime={message.createdAt}>
              {format.dateTime(new Date(message.createdAt), {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
          </LearnerText2>
          {!message.fromMe && !message.removed ? (
            reported ? (
              <LearnerText2 component="span" className="text-xs text-muted-foreground">
                {t("reported")}
              </LearnerText2>
            ) : (
              <LearnerButton
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={onReport}
              >
                <Flag className="size-3.5" aria-hidden="true" /> {t("report")}
              </LearnerButton>
            )
          ) : null}
        </div>
      </LearnerCardContent>
    </LearnerCard>
  );
}
