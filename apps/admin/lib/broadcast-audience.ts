import type { ContactFilterSet } from "@courselit/api-contract";

/**
 * The audience narrowed to subscribed contacts: who a broadcast actually
 * reaches. The count used to include contacts who never opted in, so an
 * audience of 9 unsubscribed contacts read "9 recipients" (#1112). Filters
 * are one flat list, so "any of" several conditions can't be narrowed: then
 * this is null and the page says only subscribed contacts get it.
 */
export function subscribedAudience(filter: ContactFilterSet): ContactFilterSet | null {
  if (filter.aggregator === "or" && filter.filters.length > 1) return null;
  return {
    ...filter,
    aggregator: "and",
    filters: [...filter.filters, { name: "subscription", condition: "Subscribed" }],
  };
}

/**
 * The line under the recipient count about contacts it leaves out: `total`
 * contacts match the audience, `eligible` of them are subscribed (null when
 * that couldn't be counted).
 */
export function audienceNote(
  total: number | null,
  eligible: number | null,
): string | null {
  if (total === null || total === 0) return null;
  if (eligible === null) return "Only subscribed contacts get it.";
  const left = total - eligible;
  if (left <= 0) return null;
  return left === 1
    ? "1 matching contact isn't subscribed and won't get it."
    : `${left} matching contacts aren't subscribed and won't get it.`;
}
