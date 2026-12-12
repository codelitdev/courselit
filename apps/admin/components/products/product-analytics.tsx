"use client";

import {
  BadgeCheck,
  DollarSign,
  Download,
  GraduationCap,
  Hourglass,
  PackagePlus,
  Percent,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { MetricCard } from "@/components/analytics/metric-card";
import { Resources } from "@/components/resources";
import { CourseLitInlineLoading } from "@/components/loading";
import { Button } from "@/components/ui/codelit/button";
import {
  type AnalyticsRange,
  formatAxisCurrency,
  formatGrowth,
  formatMinorCurrency,
  salesAxisTicks,
} from "@/lib/analytics";
import { orderBumpTakeRateDetail, orderBumpTakeRateText } from "@/lib/order-bump";
import {
  formatTrialConversionRate,
  type TrialStatsFields,
  trialStats,
} from "@/lib/trial-visibility";
import type { Product, School } from "./product-types";

type Metric = { count: number; growth: number | null };
type Analytics = Required<TrialStatsFields> & {
  productId: string;
  range: AnalyticsRange;
  currency: string;
  sales: {
    amountMinor: number;
    growth: number | null;
    points: Array<{ date: string; amountMinor: number }>;
  };
  customers: Metric;
  completions: Metric;
  downloads: Metric;
  /** Null when the product has no order bump and no order bump activity. */
  orderBump: {
    shown: number;
    taken: number;
    takeRate: number | null;
    revenue: { amountMinor: number; growth: number | null };
  } | null;
};


function SalesChart({
  points,
  currency,
  loading,
}: {
  points: Analytics["sales"]["points"];
  currency: string;
  loading: boolean;
}) {
  // Highest tick first: the labels column reads top to bottom.
  const axisValues = salesAxisTicks(
    Math.max(0, ...points.map((point) => point.amountMinor)),
    currency,
  ).reverse();
  const max = axisValues[0] || 1;
  const gridY = axisValues.map((_, index) =>
    axisValues.length === 1 ? 96 : 8 + (index / (axisValues.length - 1)) * 88,
  );
  const line = points
    .map((point, index) => {
      const x = points.length === 1 ? 50 : (index / (points.length - 1)) * 100;
      const y = 96 - (point.amountMinor / max) * 88;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  const labels = points.filter(
    (_, index) =>
      index === 0 ||
      index === Math.floor((points.length - 1) / 2) ||
      index === points.length - 1,
  );

  return (
    <section className="rounded-xl border bg-card p-5">
      <h2 className="text-xl font-semibold">Sales</h2>
      {loading ? (
        <CourseLitInlineLoading label="Loading sales…" className="mt-5 h-60" />
      ) : (
        <div className="mt-5" role="img" aria-label={`Sales trend in ${currency}`}>
          <div className="grid grid-cols-[max-content_minmax(0,1fr)] gap-2">
            <div
              className="flex h-56 flex-col justify-between text-right text-xs text-muted-foreground"
              aria-hidden="true"
            >
              {gridY.map((y, index) => (
                <span key={y}>{formatAxisCurrency(axisValues[index] ?? 0, currency)}</span>
              ))}
            </div>
            <svg
              viewBox="0 0 100 100"
              className="h-56 w-full overflow-visible"
              preserveAspectRatio="none"
            >
              <title>Sales trend in {currency}</title>
              {gridY.map((y) => (
                <line
                  key={y}
                  x1="0"
                  x2="100"
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeDasharray="1 1"
                  className="text-border"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <polyline
                points={line}
                fill="none"
                stroke="currentColor"
                strokeWidth="0.8"
                className="text-primary"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>
          <div className="flex justify-between gap-2 text-xs text-muted-foreground">
            {labels.map((point) => (
              <span key={point.date}>
                {/* A calendar day in the school's time zone, so read as UTC. */}
                {new Date(`${point.date}T00:00:00Z`).toLocaleDateString(undefined, {
                  day: "2-digit",
                  month: "short",
                  timeZone: "UTC",
                })}
              </span>
            ))}
          </div>
          <p className="sr-only">
            {points
              .map(
                (point) =>
                  `${point.date}: ${formatMinorCurrency(point.amountMinor, currency)}`,
              )
              .join(", ")}
          </p>
        </div>
      )}
    </section>
  );
}

export function ProductAnalytics({
  productId,
  school,
  productKind,
  contentCount,
  range,
}: {
  productId: string;
  school: School;
  productKind: Product["kind"];
  contentCount: number;
  range: AnalyticsRange;
}) {
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void fetch(
      `/api/v1/products/${encodeURIComponent(productId)}/analytics?range=${range}`,
      {
        credentials: "include",
        cache: "no-store",
        headers: { "x-school-id": school.id },
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load product analytics.");
        return (await response.json()) as Analytics;
      })
      .then((body) => setData(body))
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load product analytics.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [productId, range, school.id]);

  const currency = data?.currency ?? school.currency ?? "USD";
  const salesValue = data ? formatMinorCurrency(data.sales.amountMinor, currency) : "—";
  const compare = range !== "lifetime";
  const completionMetric =
    productKind === "course" ? data?.completions : data?.downloads;
  const completionTitle =
    productKind === "course" ? "People who completed the course" : "Downloads";
  const CompletionIcon = productKind === "course" ? GraduationCap : Download;

  const points = data?.sales.points ?? [];
  const trials = trialStats(data);

  return (
    <div className="space-y-5">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {contentCount === 0 ? (
        <div className="rounded-md border-2 border-dashed px-2 py-16 text-center text-sm text-muted-foreground">
          <p className="mb-4">
            Your product is empty. Add some content to make it look interesting.
          </p>
          <Button asChild size="sm">
            <Link href={`/products/${encodeURIComponent(productId)}/content`}>
              Edit content
            </Link>
          </Button>
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <MetricCard
          title="Sales"
          icon={DollarSign}
          value={salesValue}
          comparison={compare && data ? formatGrowth(data.sales.growth) : null}
          loading={loading}
        />
        <MetricCard
          title="Customers"
          icon={Users}
          value={data?.customers.count.toLocaleString() ?? "—"}
          comparison={compare && data ? formatGrowth(data.customers.growth) : null}
          loading={loading}
          href={`/products/${encodeURIComponent(productId)}/customers`}
        />
        <MetricCard
          title={completionTitle}
          icon={CompletionIcon}
          value={completionMetric?.count.toLocaleString() ?? "—"}
          comparison={
            compare && completionMetric ? formatGrowth(completionMetric.growth) : null
          }
          loading={loading}
        />
      </div>
      {data?.orderBump ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <MetricCard
            title="Order bump take rate"
            icon={Percent}
            value={orderBumpTakeRateText(data.orderBump.takeRate)}
            comparison={orderBumpTakeRateDetail(data.orderBump)}
            loading={loading}
          />
          <MetricCard
            title="Order bump revenue"
            icon={PackagePlus}
            value={formatMinorCurrency(data.orderBump.revenue.amountMinor, currency)}
            comparison={compare ? formatGrowth(data.orderBump.revenue.growth) : null}
            loading={loading}
          />
        </div>
      ) : null}
      {trials ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <MetricCard
            title="Trials started"
            icon={Hourglass}
            value={trials.started.toLocaleString()}
            comparison={null}
            loading={loading}
          />
          <MetricCard
            title="Trials converted"
            icon={BadgeCheck}
            value={trials.converted.toLocaleString()}
            comparison="Counted as sales once they convert"
            loading={loading}
          />
          <MetricCard
            title="Trial conversion rate"
            icon={Percent}
            value={formatTrialConversionRate(trials.conversionRate)}
            comparison={null}
            loading={loading}
          />
        </div>
      ) : null}
      <SalesChart points={points} currency={currency} loading={loading} />
      <Resources
        links={[
          {
            href:
              productKind === "course"
                ? "https://docs.courselit.app/courses/add-content/"
                : "https://docs.courselit.app/downloads/add-content/",
            text: "Add content to a product",
          },
          {
            href:
              productKind === "course"
                ? "https://docs.courselit.app/courses/introduction/"
                : "https://docs.courselit.app/downloads/introduction/",
            text: "Understand the product dashboard",
          },
        ]}
      />
    </div>
  );
}
