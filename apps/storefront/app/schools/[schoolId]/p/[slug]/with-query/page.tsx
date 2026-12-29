import type { Metadata } from "next";
import { PublicSalesPage, salesPageMetadata } from "@/components/public-sales-page";

interface Props {
  params: Promise<{ schoolId: string; slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * `/p/<slug>?…`, sent here by proxy.ts. A page from CourseLit 0.74 redirects
 * to its new address with its query (campaign tags), which a cached page
 * can't read, so this one renders on every visit.
 */
export function generateMetadata({ params }: Props): Promise<Metadata> {
  return salesPageMetadata({ params });
}

export default function SalesPageWithQuery({ params, searchParams }: Props) {
  return <PublicSalesPage params={params} searchParams={searchParams} />;
}
