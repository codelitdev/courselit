"use client";

import { useTranslations } from "use-intl";
import { LearnerCard, LearnerCardContent, LearnerText2 } from "./themed-page-builder";
import { LearnerSessionProvider } from "./auth/learner-session";
import { LearnerFeed } from "./dashboard/learner-feed";

/**
 * Product discussions are ordinary posts in the product's canonical space.
 * The space feed owns posting, reactions, and navigation to post discussions.
 */
export function CourseSpaceDiscussion({
  spaceId,
  previewToken,
  embeddedPostId,
  onEmbeddedPostIdChange,
}: {
  spaceId: string | null | undefined;
  previewToken?: string | null;
  embeddedPostId?: string | null;
  onEmbeddedPostIdChange?: (postId: string | null) => void;
}) {
  const t = useTranslations("community.courseDiscussion");
  if (!spaceId) return null;

  if (previewToken) {
    return (
      <LearnerCard>
        <LearnerCardContent>
          <LearnerText2 className="text-muted-foreground">
            {t("previewOnly")}
          </LearnerText2>
        </LearnerCardContent>
      </LearnerCard>
    );
  }

  // The course viewer sits outside the logged-in dashboard layout, so the
  // feed needs its own learner session.
  return (
    <LearnerSessionProvider>
      <LearnerFeed
        spaceId={spaceId}
        embeddedPostDetails
        embeddedPostId={embeddedPostId}
        onEmbeddedPostIdChange={onEmbeddedPostIdChange}
      />
    </LearnerSessionProvider>
  );
}
