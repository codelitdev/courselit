import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";

/** A dashboard figure with its comparison line, as on product and community analytics. */
export function MetricCard({
  title,
  icon: Icon,
  value,
  comparison,
  loading,
  href,
}: {
  title: string;
  icon: LucideIcon;
  value: string;
  /** Hidden when null: lifetime has no earlier period to compare with. */
  comparison: string | null;
  loading: boolean;
  href?: string;
}) {
  const card = (
    <div className="h-full rounded-xl border bg-card p-5">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-sm font-medium">{title}</h2>
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      </div>
      {loading ? (
        <div role="status" aria-label={`Loading ${title}…`}>
          <Skeleton className="mt-3 h-8 w-24" />
          <Skeleton className="mt-2 h-3 w-32" />
        </div>
      ) : (
        <>
          <p className="mt-3 text-2xl font-semibold">{value}</p>
          {comparison === null ? null : (
            <p className="mt-1 text-xs text-muted-foreground">{comparison}</p>
          )}
        </>
      )}
    </div>
  );
  return href ? (
    <Link
      href={href}
      className="block h-full rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {card}
    </Link>
  ) : (
    card
  );
}
