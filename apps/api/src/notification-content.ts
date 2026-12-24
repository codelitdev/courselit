import {
  communitySearchSnippet,
  communitySearchText,
} from "@courselit/api-contract/community-search";
import type { LearnerTranslator } from "@courselit/learner-i18n";
import { NOTIFICATION_EXCERPT_LENGTH } from "./notification-email-policy.js";
import type { NotificationEmailContent } from "./school-emails.js";

/**
 * The opening words of a post or comment as plain text, for a notification
 * email or digest line: the editor's document flattened to its text, an API
 * body's `@[Name](id)` mention tokens shown as `@Name`, whitespace collapsed,
 * and cut at a word with "…". Null when there are no words. It is plain text;
 * the email renderer escapes it.
 */
export function notificationExcerpt(
  content: string | null | undefined,
  length = NOTIFICATION_EXCERPT_LENGTH,
): string | null {
  if (!content) return null;
  const text = communitySearchText(content).replace(/@\[([^\]]+)\]\([^)\s]+\)/g, "@$1");
  const excerpt = communitySearchSnippet(text, [], length);
  return excerpt.length > 0 ? excerpt : null;
}

type LearnerNotificationContent = {
  title: string;
  body: string;
  /** Listed under the line in a digest. */
  detail: string | null;
  email: NotificationEmailContent;
};

/** A new space post, for its followers: who posted what, where, and how it
 * begins. Without an author name, it falls back to "Someone posted in …". */
export function spacePostNotificationContent(
  { t }: Pick<LearnerTranslator, "t">,
  input: { author: string | null; post: string; space: string; excerpt: string | null },
): LearnerNotificationContent {
  const body = input.author
    ? t("emails.learnerNotifications.newSpacePostByAuthorBody", {
        author: input.author,
        post: input.post,
        space: input.space,
      })
    : t("emails.learnerNotifications.newSpacePostBody", { space: input.space });
  return {
    title: t("emails.learnerNotifications.newSpacePostTitle"),
    body,
    detail: input.excerpt,
    email: {
      subject: t("emails.learnerNotifications.newSpacePostSubject", {
        space: input.space,
        post: input.post,
      }),
      paragraphs: [body],
      ...(input.excerpt ? { quote: input.excerpt } : {}),
      steps: [],
    },
  };
}

/** A mention in a post or a comment: who wrote it, when they have a name. */
export function mentionNotificationBody(
  { t }: Pick<LearnerTranslator, "t">,
  input: { inComment: boolean; author: string | null; post: string },
): string {
  const { author, post } = input;
  if (input.inComment) {
    return author
      ? t("emails.learnerNotifications.mentionCommentByAuthorBody", { author, post })
      : t("emails.learnerNotifications.mentionCommentBody", { post });
  }
  return author
    ? t("emails.learnerNotifications.mentionPostByAuthorBody", { author, post })
    : t("emails.learnerNotifications.mentionPostBody", { post });
}

/** A new comment or reply on a post: who wrote it, and how it begins. */
export function commentNotificationContent(
  { t }: Pick<LearnerTranslator, "t">,
  input: {
    isReply: boolean;
    author: string | null;
    post: string;
    excerpt: string | null;
  },
): LearnerNotificationContent {
  const body = input.author
    ? input.isReply
      ? t("emails.learnerNotifications.newReplyByAuthorBody", {
          author: input.author,
          post: input.post,
        })
      : t("emails.learnerNotifications.newCommentByAuthorBody", {
          author: input.author,
          post: input.post,
        })
    : input.isReply
      ? t("emails.learnerNotifications.newReplyBody", { post: input.post })
      : t("emails.learnerNotifications.newCommentBody", { post: input.post });
  return {
    title: input.isReply
      ? t("emails.learnerNotifications.newReplyTitle")
      : t("emails.learnerNotifications.newCommentTitle"),
    body,
    detail: input.excerpt,
    email: {
      paragraphs: [body],
      ...(input.excerpt ? { quote: input.excerpt } : {}),
      steps: [],
    },
  };
}
