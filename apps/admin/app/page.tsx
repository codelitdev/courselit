"use client";

import {
  BadgeCheck,
  DollarSign,
  ExternalLink,
  Hourglass,
  Mail,
  Percent,
  UserPlus,
  Users,
} from "lucide-react";
import { Line, LineChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { AuthGate } from "../components/auth-gate";
import { CourseLitInlineLoading, CourseLitLoading } from "../components/loading";
import { useAdminShellContext } from "../components/layout/admin-shell-context";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Button } from "../components/ui/codelit/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/codelit/select";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "../components/ui/chart";
import { OnboardingVisibilityMenu } from "../components/onboarding/checklist/onboarding-menu";
import {
  OverviewNextStepCard,
  OverviewTrialBadge,
} from "../components/onboarding/checklist/overview-next-step";
import { MarketingPreferenceCard } from "../components/marketing-preference";
import { useOnboarding } from "../components/onboarding/checklist/use-onboarding";
import {
  ANALYTICS_RANGES,
  type AnalyticsRange,
  formatAxisCurrency,
  formatGrowth,
  formatMinorCurrency,
  salesAxisTicks,
} from "../lib/analytics";
import { canSeeOverview, overviewState } from "../lib/overview-access";
import { storefrontUrl } from "../lib/storefront-url";
import {
  formatTrialConversionRate,
  type TrialStatsFields,
  trialStats,
} from "../lib/trial-visibility";


const SALES_CHART_CONFIG = {
  amountMinor: {
    label: "Sales",
    color: "var(--primary)",
  },
} satisfies ChartConfig;

type SchoolOverview = Required<TrialStatsFields> & {
  range: AnalyticsRange;
  currency: string;
  sales: {
    amountMinor: number;
    growth: number | null;
    points: Array<{ date: string; amountMinor: number }>;
  };
  customers: { count: number; growth: number | null };
  communityMembers: { count: number; growth: number | null };
  subscribers: { count: number; growth: number | null };
};

export default function HomePage() {
  const shell = useAdminShellContext();
  const account = shell?.account ?? null;
  const schools = shell?.schools ?? [];
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<SchoolOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const onboarding = useOnboarding();
  const [overviewRange, setAnalyticsRange] = useState<AnalyticsRange>("7d");

  const selected = schools.find((school) => school.selected) ?? schools[0] ?? null;
  const selectedSchoolId = selected?.id;
  const canSeeNumbers = canSeeOverview(selected);
  const visitSiteUrl = selected ? storefrontUrl("/", selected.storefrontOrigin) : null;

  useEffect(() => {
    if (!selectedSchoolId || !canSeeNumbers) {
      setLoading(false);
      return;
    }
    let active = true;
    setOverview(null);
    setFailed(false);
    void fetch(`/api/v1/school/overview?range=${overviewRange}`, {
      headers: { "x-school-id": selectedSchoolId },
      credentials: "include",
      cache: "no-store",
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then((body: SchoolOverview | null) => {
        if (!active) return;
        setOverview(body);
        setFailed(!body);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canSeeNumbers, overviewRange, selectedSchoolId]);

  const firstName = account?.name?.trim().split(/\s+/)[0];
  const trials = trialStats(overview);
  const state = overviewState({ school: selected, loaded: Boolean(overview), failed });

  return (
    <AuthGate>
      <div className="page-shell">
        {loading || !selected ? (
          <CourseLitLoading className="p-12" />
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h1 className="text-4xl font-semibold tracking-tight">
                Welcome{firstName ? `, ${firstName}` : ""}
              </h1>
              <div className="flex flex-wrap items-center gap-2">
                <OverviewTrialBadge />
                {visitSiteUrl ? (
                  <Button asChild variant="outline">
                    <a href={visitSiteUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="size-4" />
                      Visit site
                    </a>
                  </Button>
                ) : null}
                {onboarding.isOwner && onboarding.state?.checklistHidden ? (
                  <OnboardingVisibilityMenu mode="show" />
                ) : null}
                {canSeeNumbers ? (
                  <Select
                    value={overviewRange}
                    onValueChange={(value) => setAnalyticsRange(value as AnalyticsRange)}
                  >
                    <SelectTrigger className="w-[140px]" aria-label="Period">
                      <SelectValue placeholder="Select time range" />
                    </SelectTrigger>
                    <SelectContent>
                      {ANALYTICS_RANGES.map((range) => (
                        <SelectItem key={range.value} value={range.value}>
                          {range.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </div>
            </div>

            <OverviewNextStepCard />
            <MarketingPreferenceCard />

            {overview ? (
              <>
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-2">
                  <OverviewMetric
                    title="Sales"
                    icon={<DollarSign className="size-4 text-muted-foreground" />}
                    value={formatMinorCurrency(
                      overview.sales.amountMinor,
                      overview.currency,
                    )}
                    comparison={
                      overviewRange === "lifetime" ? null : formatGrowth(overview.sales.growth)
                    }
                  />
                  <OverviewMetric
                    title="Customers"
                    icon={<UserPlus className="size-4 text-muted-foreground" />}
                    value={overview.customers.count}
                    comparison={
                      overviewRange === "lifetime" ? null : formatGrowth(overview.customers.growth)
                    }
                  />
                  <OverviewMetric
                    title="New community members"
                    icon={<Users className="size-4 text-muted-foreground" />}
                    value={overview.communityMembers.count}
                    comparison={
                      overviewRange === "lifetime" ? null : formatGrowth(overview.communityMembers.growth)
                    }
                  />
                  <OverviewMetric
                    title="Subscribers"
                    icon={<Mail className="size-4 text-muted-foreground" />}
                    value={overview.subscribers.count}
                    note="People who signed up for your emails themselves"
                    comparison={
                      overviewRange === "lifetime" ? null : formatGrowth(overview.subscribers.growth)
                    }
                  />
                </div>
                {trials ? (
                  <div className="grid gap-4 md:grid-cols-3">
                    <OverviewMetric
                      title="Trials started"
                      icon={<Hourglass className="size-4 text-muted-foreground" />}
                      value={trials.started.toLocaleString()}
                      comparison={null}
                    />
                    <OverviewMetric
                      title="Trials converted"
                      icon={<BadgeCheck className="size-4 text-muted-foreground" />}
                      value={trials.converted.toLocaleString()}
                      comparison="Counted as sales once they convert"
                    />
                    <OverviewMetric
                      title="Trial conversion rate"
                      icon={<Percent className="size-4 text-muted-foreground" />}
                      value={formatTrialConversionRate(trials.conversionRate)}
                      comparison={null}
                    />
                  </div>
                ) : null}
                <SalesActivityChart
                  points={overview.sales.points}
                  currency={overview.currency}
                />
              </>
            ) : state === "no_access" ? (
              <p className="rounded-xl border bg-card p-8 text-sm text-muted-foreground">
                Your role doesn't include this school's sales and growth numbers. Use the menu
                to open the areas you work on.
              </p>
            ) : state === "failed" ? (
              <p className="rounded-xl border bg-card p-8 text-sm text-muted-foreground">
                We couldn't load this school's activity. Refresh the page to try again.
              </p>
            ) : (
              <CourseLitInlineLoading label="Loading activity…" className="rounded-xl border bg-card p-8" />
            )}
          </div>
        )}
      </div>
    </AuthGate>
  );
}


function formatDate(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
}

function OverviewMetric({
  title,
  icon,
  value,
  comparison,
  note,
}: {
  title: string;
  icon: ReactNode;
  value: string | number;
  /** Hidden when null: lifetime has no earlier period to compare with. */
  comparison: string | null;
  /** What the number counts, when its title alone can mislead. */
  note?: string;
}) {
  return (
    <div className="rounded-xl border bg-card p-5">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-medium">{title}</h2>
        {icon}
      </div>
      <p className="mt-3 text-2xl font-semibold tracking-tight">{value}</p>
      {comparison === null ? null : (
        <p className="mt-1 text-xs text-muted-foreground">{comparison}</p>
      )}
      {note ? <p className="mt-1 text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function SalesActivityChart({
  points,
  currency,
}: {
  points: SchoolOverview["sales"]["points"];
  currency: string;
}) {
  const xAxisInterval = points.length > 14 ? Math.ceil(points.length / 7) - 1 : 0;
  const yTicks = salesAxisTicks(
    Math.max(0, ...points.map((point) => point.amountMinor)),
    currency,
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle>Sales</CardTitle>
      </CardHeader>
      <CardContent>
        <ChartContainer config={SALES_CHART_CONFIG} className="h-60 w-full aspect-auto">
          <LineChart
            accessibilityLayer
            data={points}
            margin={{ left: 12, right: 12, top: 12, bottom: 0 }}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              interval={xAxisInterval}
              tickFormatter={formatDate}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              width={56}
              ticks={yTicks}
              domain={[0, yTicks[yTicks.length - 1] ?? 0]}
              allowDecimals={false}
              tickFormatter={(value) => formatAxisCurrency(Number(value), currency)}
            />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  indicator="line"
                  labelFormatter={(value) => formatDate(String(value))}
                  formatter={(value) => formatMinorCurrency(Number(value), currency)}
                />
              }
            />
            <Line
              dataKey="amountMinor"
              type="monotone"
              stroke="var(--color-amountMinor)"
              strokeWidth={2}
              dot={false}
            />
          </LineChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
