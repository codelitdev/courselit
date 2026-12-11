import { LearnerConversation } from "@/components/communities/learner-conversation";

// One direct conversation; the dashboard layout adds the shell.

export default async function LearnerConversationPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <LearnerConversation conversationId={conversationId} />;
}
