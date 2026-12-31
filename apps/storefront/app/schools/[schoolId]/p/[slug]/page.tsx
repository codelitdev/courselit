import type { Metadata } from "next";
import { PublicSalesPage, salesPageMetadata } from "@/components/public-sales-page";

interface Props {
  params: Promise<{ schoolId: string; slug: string }>;
}

/** Rendered once per school and address, then served from the cache until the
 * school changes. Nothing here may read the request. */
export const generateStaticParams = () => [];

export function generateMetadata({ params }: Props): Promise<Metadata> {
  return salesPageMetadata({ params });
}

export default function SalesPage({ params }: Props) {
  return <PublicSalesPage params={params} />;
}
