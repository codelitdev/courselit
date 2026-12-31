import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicCheckoutSession } from "@/components/public-checkout-session";
import { PublicSitePage } from "@/components/public-site-page";
import { getStorefrontTranslator } from "@/lib/i18n";

interface Props {
  params: Promise<{ schoolId: string }>;
  searchParams: Promise<{
    session?: string;
    /** `submitted` when the payment page sends back a learner who paid. */
    payment?: string;
  }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ schoolId: string }>;
}): Promise<Metadata> {
  const { schoolId } = await params;
  const { t } = await getStorefrontTranslator(schoolId);
  return { title: t("checkout.title") };
}

export default async function CheckoutPage({ params, searchParams }: Props) {
  const { schoolId } = await params;
  const { session, payment } = await searchParams;
  if (!session) notFound();
  return (
    <PublicSitePage
      pageSlug="checkout"
      allowEmpty
      systemRoute="checkout"
      systemContent={
        <PublicCheckoutSession
          sessionId={session}
          paymentSubmitted={payment === "submitted"}
        />
      }
      schoolId={schoolId}
    />
  );
}
