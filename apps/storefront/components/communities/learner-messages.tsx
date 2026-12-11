"use client";

import type { learnerConversationSchema } from "@courselit/api-contract";
import { MessageCircle } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import type { z } from "zod";
import { refreshLearnerUnreadMessages } from "@/components/communities/use-learner-unread-messages";
import { CourseLitLoading, CourseLitLoadingIcon } from "@/components/course-lit-loader";
import {
  LearnerAvatar,
  LearnerAvatarFallback,
  LearnerAvatarImage,
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerHeader1,
  LearnerHeader2,
  LearnerText2,
} from "@/components/themed-page-builder";
import { memberInitials } from "@/lib/community-directory";
import { conversationHref, conversationsPath } from "@/lib/direct-messages";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";

export type LearnerConversationItem = z.infer<typeof learnerConversationSchema>;

type ConversationPage = {
  enabled: boolean;
  items: LearnerConversationItem[];
  nextCursor: string | null;
};

const PAGE_SIZE = 20;

/**
 * The learner's direct conversations, latest message first (#988). Only the
 * learner and the other person can read a conversation.
 */
export function LearnerMessages() {
  const t = useTranslations("community.directMessages");
  const errorText = useLearnerErrorMessage();
  const [page, setPage] = useState<ConversationPage | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(
    () => requestJson<ConversationPage>(conversationsPath({ limit: PAGE_SIZE })),
    [],
  );

  useEffect(() => {
    void attempt; // Retrying reloads the list.
    let active = true;
    setError(null);
    void load()
      .then((body) => {
        if (active) setPage(body);
      })
      .catch((caught) => {
        if (active) setError(errorText(caught, t("loadError")));
      });
    void refreshLearnerUnreadMessages();
    return () => {
      active = false;
    };
  }, [attempt, load, t, errorText]);

  async function loadMore() {
    if (!page?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const body = await requestJson<ConversationPage>(
        conversationsPath({ limit: PAGE_SIZE, cursor: page.nextCursor }),
      );
      setPage((current) =>
        current
          ? {
              ...body,
              items: [
                ...current.items,
                ...body.items.filter(
                  (item) => !current.items.some((existing) => existing.id === item.id),
                ),
              ],
            }
          : body,
      );
    } catch (caught) {
      setError(errorText(caught, t("loadError")));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-7">
      <header>
        <LearnerHeader1>{t("title")}</LearnerHeader1>
        <LearnerText2 className="mt-2 text-muted-foreground">
          {t("subtitle")}
        </LearnerText2>
      </header>
      {error ? (
        <LearnerCard>
          <LearnerCardContent className="grid justify-items-start gap-3">
            <LearnerText2 className="text-destructive" role="alert">
              {error}
            </LearnerText2>
            <LearnerButton
              variant="outline"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {t("retry")}
            </LearnerButton>
          </LearnerCardContent>
        </LearnerCard>
      ) : !page ? (
        <CourseLitLoading label={t("loading")} className="min-h-64" />
      ) : !page.enabled ? (
        <EmptyCard title={t("disabledTitle")} body={t("disabledBody")} />
      ) : page.items.length === 0 ? (
        <EmptyCard title={t("emptyTitle")} body={t("emptyBody")} />
      ) : (
        <section className="grid gap-3" aria-label={t("title")}>
          <ul className="grid gap-3">
            {page.items.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow conversation={conversation} />
              </li>
            ))}
          </ul>
          {page.nextCursor ? (
            <LearnerButton
              type="button"
              variant="outline"
              className="justify-self-center"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? <CourseLitLoadingIcon size={14} /> : t("loadMore")}
            </LearnerButton>
          ) : null}
        </section>
      )}
    </div>
  );
}

function EmptyCard({ title, body }: { title: string; body: string }) {
  return (
    <LearnerCard>
      <LearnerCardContent className="grid justify-items-start gap-3">
        <MessageCircle aria-hidden="true" className="size-8 text-muted-foreground" />
        <LearnerHeader2>{title}</LearnerHeader2>
        <LearnerText2 className="text-muted-foreground">{body}</LearnerText2>
      </LearnerCardContent>
    </LearnerCard>
  );
}

function ConversationRow({ conversation }: { conversation: LearnerConversationItem }) {
  const t = useTranslations("community.directMessages");
  const tDirectory = useTranslations("community.directory");
  const format = useFormatter();
  const { member, lastMessage, unreadCount } = conversation;
  const preview = lastMessage
    ? lastMessage.fromMe
      ? t("you", { preview: lastMessage.preview })
      : lastMessage.preview
    : "";
  return (
    <Link href={conversationHref(conversation.id)} className="block">
      <LearnerCard>
        <LearnerCardContent className="flex items-center gap-4">
          <LearnerAvatar className="size-11 shrink-0">
            {member.imageUrl ? (
              <LearnerAvatarImage
                src={member.imageUrl}
                alt={tDirectory("photoAlt", { name: member.name })}
              />
            ) : null}
            <LearnerAvatarFallback>{memberInitials(member.name)}</LearnerAvatarFallback>
          </LearnerAvatar>
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <LearnerText2
                component="span"
                className={`truncate ${unreadCount > 0 ? "font-semibold" : "font-medium"}`}
              >
                {member.name}
              </LearnerText2>
              {member.team ? (
                <LearnerBadge variant="secondary">{t("team")}</LearnerBadge>
              ) : null}
              {lastMessage ? (
                <LearnerText2
                  component="span"
                  className="ml-auto shrink-0 text-sm text-muted-foreground"
                >
                  <time dateTime={lastMessage.createdAt}>
                    {format.relativeTime(new Date(lastMessage.createdAt))}
                  </time>
                </LearnerText2>
              ) : null}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <LearnerText2
                component="span"
                className={`truncate text-sm ${unreadCount > 0 ? "" : "text-muted-foreground"}`}
              >
                {preview}
              </LearnerText2>
              {unreadCount > 0 ? (
                <LearnerBadge
                  className="ml-auto shrink-0"
                  aria-label={t("unread", { count: unreadCount })}
                >
                  {unreadCount}
                </LearnerBadge>
              ) : null}
            </div>
          </div>
        </LearnerCardContent>
      </LearnerCard>
    </Link>
  );
}
