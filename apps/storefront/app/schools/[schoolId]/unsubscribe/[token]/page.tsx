// The page a learner notification email's unsubscribe link opens, inside the
// school's own site. A mailbox provider's one-click POST to the same URL is
// sent to the API by proxy.ts instead.
import type { Metadata } from "next";
import { PublicNotificationUnsubscribe } from "@/components/notifications/public-notification-unsubscribe";
import { PublicSitePage } from "@/components/public-site-page";
import { getStorefrontTranslator } from "@/lib/i18n";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}): Promise<Metadata> {
  const { schoolId } = await params;
  const { t } = await getStorefrontTranslator(schoolId);
  return {
    title: t("blocks.notificationUnsubscribe.title"),
    robots: { index: false, follow: false },
  };
}

export default async function NotificationUnsubscribePage({
  params,
}: {
  params: Promise<{ schoolId: string; token: string }>;
}) {
  const { schoolId, token } = await params;
  return (
    <PublicSitePage
      pageSlug="unsubscribe"
      allowEmpty
      systemRoute="newsletter"
      systemContent={
        <PublicNotificationUnsubscribe token={decodeURIComponent(token)} />
      }
      schoolId={schoolId}
    />
  );
}
