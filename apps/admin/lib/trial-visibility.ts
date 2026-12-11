/**
 * Free-trial visibility in the admin: the "Trial" badge on Customers and
 * community Members rows, the trialing filter on those lists, and the trial
 * figures on the sales overview and product analytics.
 */

/** The trial fields the API puts on customer and community member rows. */
export type TrialRowFields = {
  trialing?: boolean;
  trialEndsAt?: string | null;
  trialConvertedAt?: string | null;
};

/** "16 Dec", with the year only when it isn't this year's. */
export function formatTrialDate(
  value: string,
  options: { now?: Date; locale?: string; timeZone?: string } = {},
): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const now = options.now ?? new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(options.locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
}

/**
 * The badge on a trialing row: "Trial · ends 16 Dec", or "Trial" when the end
 * date is unknown. Null when the row isn't on a trial.
 */
export function trialBadgeText(
  row: TrialRowFields,
  options: { now?: Date; locale?: string; timeZone?: string } = {},
): string | null {
  if (!row.trialing) return null;
  const ends = row.trialEndsAt ? formatTrialDate(row.trialEndsAt, options) : null;
  return ends ? `Trial · ends ${ends}` : "Trial";
}

/** "Converted from trial" on a row whose trial became a paid subscription. */
export function trialConvertedText(row: TrialRowFields): string | null {
  return !row.trialing && row.trialConvertedAt ? "Converted from trial" : null;
}

/** The query for one page of a product's customers. */
export function customersQuery(input: {
  page: number;
  limit: number;
  search?: string;
  trialing?: boolean;
}): string {
  const query = new URLSearchParams({
    page: String(input.page),
    limit: String(input.limit),
  });
  if (input.search) query.set("q", input.search);
  if (input.trialing) query.set("trialing", "true");
  return query.toString();
}

/**
 * The community Members filter as list query params. "trialing" isn't a
 * membership status: it lists active members on a free trial.
 */
export function memberFilterParams(
  filter: string,
): { status?: string; trialing?: "true" } {
  if (filter === "all") return {};
  if (filter === "trialing") return { trialing: "true" };
  return { status: filter };
}

/** Whether an updated member still belongs in the filtered list. */
export function matchesMemberFilter(
  member: TrialRowFields & { status: string },
  filter: string,
): boolean {
  if (filter === "all") return true;
  if (filter === "trialing") return Boolean(member.trialing) && member.status === "active";
  return member.status === filter;
}

/** The trial figures on `getSchoolOverview` and `getProductAnalytics`. */
export type TrialStatsFields = {
  trialsStarted?: number | null;
  trialsConverted?: number | null;
  trialConversionRate?: number | null;
};

export type TrialStats = {
  started: number;
  converted: number;
  conversionRate: number | null;
};

/**
 * The trial figures to show, or null to hide them: a school (or product) with
 * no trials started or converted in the period isn't using trials there, and
 * shouldn't see three empty cards.
 */
export function trialStats(data: TrialStatsFields | null | undefined): TrialStats | null {
  const started = data?.trialsStarted ?? 0;
  const converted = data?.trialsConverted ?? 0;
  if (started === 0 && converted === 0) return null;
  return {
    started,
    converted,
    conversionRate: data?.trialConversionRate ?? null,
  };
}

/** A 0–1 conversion rate as "42%", or "—" when there's nothing to divide. */
export function formatTrialConversionRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  return `${Math.round(rate * 100)}%`;
}
