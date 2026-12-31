import { LearnerNotifications } from "@/components/notifications/learner-notifications";
import { learnerPageMetadata } from "@/lib/learner-page-metadata";

export const generateMetadata = learnerPageMetadata((t) => t("account.notifications.title"));

export default function AccountNotificationsPage() {
  return <LearnerNotifications />;
}
