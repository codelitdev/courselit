// The page a newsletter double opt-in email links to, inside the school's own site.
import type { Metadata } from "next";
import { PublicNewsletterConfirm } from "@/components/public-newsletter-confirm";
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
    title: t("blocks.newsletterConfirm.title"),
    robots: { index: false, follow: false },
  };
}

export default async function NewsletterConfirmPage({
  params,
}: {
  params: Promise<{ schoolId: string; token: string }>;
}) {
  const { schoolId, token } = await params;
  return (
    <PublicSitePage
      pageSlug="newsletter"
      allowEmpty
      systemRoute="newsletter"
      systemContent={<PublicNewsletterConfirm token={decodeURIComponent(token)} />}
      schoolId={schoolId}
    />
  );
}
