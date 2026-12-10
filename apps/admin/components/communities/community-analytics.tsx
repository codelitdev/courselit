"use client";

import type { CommunityAnalytics as Analytics } from "@courselit/api-contract";
import {
  Activity,
  DollarSign,
  LogOut,
  MessageSquare,
  Repeat,
  UserPlus,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { MetricCard } from "@/components/analytics/metric-card";
import { CourseLitInlineLoading } from "@/components/loading";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import {
  ANALYTICS_RANGES,
  type AnalyticsRange,
  activeShare,
  formatGrowth,
  formatMinorCurrency,
  formatRate,
  formatWeekLabel,
} from "@/lib/analytics";
import type { StorefrontPlan } from "./community-shared";

const ALL_PLANS = "all";

const ACTIVE_CHART = {
  count: { label: "Active members", color: "var(--primary)" },
} satisfies ChartConfig;
const CONTENT_CHART = {
  posts: { label: "Posts", color: "var(--primary)" },
  comments: { label: "Comments", color: "var(--muted-foreground)" },
} satisfies ChartConfig;
const MEMBERSHIP_CHART = {
  joins: { label: "Joined", color: "var(--success)" },
  leaves: { label: "Left", color: "var(--destructive)" },
} satisfies ChartConfig;

function formatDay(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
}

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function WeeklyChart({
  weeks,
  config,
}: {
  weeks: Analytics["weeks"];
  config: typeof CONTENT_CHART | typeof MEMBERSHIP_CHART;
}) {
  const keys = Object.keys(config) as Array<keyof typeof config>;
  return (
    <ChartContainer config={config} className="aspect-auto h-60 w-full">
      <BarChart
        accessibilityLayer
        data={weeks}
        margin={{ left: 0, right: 12, top: 12 }}
      >
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="weekStart"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          interval={weeks.length > 12 ? Math.ceil(weeks.length / 6) - 1 : 0}
          tickFormatter={formatWeekLabel}
        />
        <YAxis tickLine={false} axisLine={false} width={32} allowDecimals={false} />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              labelFormatter={(value) => `Week of ${formatWeekLabel(String(value))}`}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        {keys.map((key) => (
          <Bar
            key={String(key)}
            dataKey={String(key)}
            fill={`var(--color-${String(key)})`}
            radius={4}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}

export function CommunityAnalytics({
  communityId,
  plans,
  request,
}: {
  communityId: string;
  plans: StorefrontPlan[];
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
}) {
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const [planId, setPlanId] = useState<string>(ALL_PLANS);
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ range });
    if (planId !== ALL_PLANS) params.set("planId", planId);
    void request<Analytics>(
      `/api/v1/communities/${encodeURIComponent(communityId)}/analytics?${params.toString()}`,
    )
      .then((body) => {
        if (active) setData(body);
      })
      .catch((caught) => {
        if (active) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load community analytics.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [communityId, planId, range, request]);

  const compare = range !== "lifetime";
  const growth = (value: number | null | undefined) =>
    compare && data && value !== undefined ? formatGrowth(value) : null;
  const currency = data?.currency ?? "USD";
  const count = (value: number | undefined) => value?.toLocaleString() ?? "—";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Select value={planId} onValueChange={setPlanId}>
          <SelectTrigger className="w-[180px]" aria-label="Plan">
            <SelectValue placeholder="All plans" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PLANS}>All plans</SelectItem>
            {plans.map((plan) => (
              <SelectItem key={plan.id} value={plan.id}>
                {plan.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={range}
          onValueChange={(value) => setRange(value as AnalyticsRange)}
        >
          <SelectTrigger className="w-[140px]" aria-label="Time range">
            <SelectValue placeholder="Select time range" />
          </SelectTrigger>
          <SelectContent>
            {ANALYTICS_RANGES.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          title="Members"
          icon={Users}
          value={count(data?.members)}
          comparison={null}
          loading={loading}
          href="/community/memberships"
        />
        <MetricCard
          title="Daily active"
          icon={Activity}
          value={count(data?.activeMembers.daily)}
          comparison={data ? activeShare(data.activeMembers.daily, data.members) : null}
          loading={loading}
        />
        <MetricCard
          title="Weekly active"
          icon={Activity}
          value={count(data?.activeMembers.weekly)}
          comparison={
            data ? activeShare(data.activeMembers.weekly, data.members) : null
          }
          loading={loading}
        />
        <MetricCard
          title="Monthly active"
          icon={Activity}
          value={count(data?.activeMembers.monthly)}
          comparison={
            data ? activeShare(data.activeMembers.monthly, data.members) : null
          }
          loading={loading}
        />
        <MetricCard
          title="Posts"
          icon={MessageSquare}
          value={count(data?.posts.count)}
          comparison={growth(data?.posts.growth)}
          loading={loading}
        />
        <MetricCard
          title="Comments"
          icon={MessageSquare}
          value={count(data?.comments.count)}
          comparison={growth(data?.comments.growth)}
          loading={loading}
        />
        <MetricCard
          title="Joined"
          icon={UserPlus}
          value={count(data?.joins.count)}
          comparison={growth(data?.joins.growth)}
          loading={loading}
        />
        <MetricCard
          title="Left"
          icon={LogOut}
          value={count(data?.leaves.count)}
          comparison={data ? `Churn ${formatRate(data.churnRate)}` : null}
          loading={loading}
        />
        <MetricCard
          title="Revenue"
          icon={DollarSign}
          value={data ? formatMinorCurrency(data.revenue.amountMinor, currency) : "—"}
          comparison={growth(data?.revenue.growth)}
          loading={loading}
        />
        <MetricCard
          title="Revenue per member"
          icon={DollarSign}
          value={
            data?.revenue.perMemberMinor == null
              ? "—"
              : formatMinorCurrency(data.revenue.perMemberMinor, currency)
          }
          comparison={null}
          loading={loading}
        />
        <MetricCard
          title="MRR"
          icon={Repeat}
          value={data ? formatMinorCurrency(data.mrr.amountMinor, currency) : "—"}
          comparison={
            data
              ? `${data.mrr.subscriptions.toLocaleString()} active subscription${data.mrr.subscriptions === 1 ? "" : "s"}`
              : null
          }
          loading={loading}
        />
        <MetricCard
          title="Active in period"
          icon={Activity}
          value={count(data?.activeMembers.period.count)}
          comparison={growth(data?.activeMembers.period.growth)}
          loading={loading}
        />
      </div>

      {loading || !data ? (
        <CourseLitInlineLoading
          label="Loading charts…"
          className="rounded-xl border bg-card p-8"
        />
      ) : (
        <>
          <ChartCard title="Active members per day">
            <ChartContainer config={ACTIVE_CHART} className="aspect-auto h-60 w-full">
              <LineChart
                accessibilityLayer
                data={data.activeMembers.points}
                margin={{ left: 0, right: 12, top: 12 }}
              >
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="date"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  interval={
                    data.activeMembers.points.length > 14
                      ? Math.ceil(data.activeMembers.points.length / 7) - 1
                      : 0
                  }
                  tickFormatter={formatDay}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={32}
                  allowDecimals={false}
                />
                <ChartTooltip
                  cursor={false}
                  content={
                    <ChartTooltipContent
                      indicator="line"
                      labelFormatter={(value) => formatDay(String(value))}
                    />
                  }
                />
                <Line
                  dataKey="count"
                  type="monotone"
                  stroke="var(--color-count)"
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ChartContainer>
          </ChartCard>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="Posts and comments per week">
              <WeeklyChart weeks={data.weeks} config={CONTENT_CHART} />
            </ChartCard>
            <ChartCard title="Joined and left per week">
              <WeeklyChart weeks={data.weeks} config={MEMBERSHIP_CHART} />
            </ChartCard>
          </div>
          <ChartCard title="Top spaces">
            {data.topSpaces.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No posts or comments in this period.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-4 font-medium">Space</th>
                      <th className="py-2 pr-4 text-right font-medium">Posts</th>
                      <th className="py-2 pr-4 text-right font-medium">Comments</th>
                      <th className="py-2 text-right font-medium">Contributors</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topSpaces.map((space) => (
                      <tr key={space.spaceId} className="border-t">
                        <td className="max-w-[16rem] truncate py-2 pr-4">
                          {space.name}
                        </td>
                        <td className="py-2 pr-4 text-right">
                          {space.posts.toLocaleString()}
                        </td>
                        <td className="py-2 pr-4 text-right">
                          {space.comments.toLocaleString()}
                        </td>
                        <td className="py-2 text-right">
                          {space.contributors.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </ChartCard>
        </>
      )}
    </div>
  );
}
