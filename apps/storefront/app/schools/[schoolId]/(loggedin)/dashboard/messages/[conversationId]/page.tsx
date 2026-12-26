import { LearnerConversation } from "@/components/communities/learner-conversation";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

// One direct conversation; the dashboard layout adds the shell.

export const generateMetadata = learnerPageMetadata((t) => t("layout.navMessages"));

export default async function LearnerConversationPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <LearnerConversation conversationId={conversationId} />;
}
