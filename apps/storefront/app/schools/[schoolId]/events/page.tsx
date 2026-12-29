import type { Metadata } from "next";
import { PublicEvents } from "@/components/events/public-events";
import { PublicSitePage } from "@/components/public-site-page";
import { listPublicEvents } from "@/lib/courselit-public";
import { getStorefrontTranslator } from "@/lib/i18n";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}): Promise<Metadata> {
  const { schoolId } = await params;
  const { t } = await getStorefrontTranslator(schoolId);
  return { title: t("events.title") };
}

/** Rendered once per school and address, then served from the cache until the
 * school changes. Nothing here may read the
 * request. */
export const generateStaticParams = () => [];

/** The school's public events, rendered on the server. */
export default async function PublicEventsPage({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}) {
  const { schoolId } = await params;
  const [upcoming, past] = await Promise.all([
    listPublicEvents(schoolId, "upcoming"),
    listPublicEvents(schoolId, "past"),
  ]);
  return (
    <PublicSitePage
      pageSlug="events"
      allowEmpty
      systemRoute="events"
      systemContent={<PublicEvents upcoming={upcoming} past={past.slice(0, 10)} />}
      schoolId={schoolId}
    />
  );
}
