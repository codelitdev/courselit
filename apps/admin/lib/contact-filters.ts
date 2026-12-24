import type { ContactFilter, ContactFilterSet } from "@courselit/api-contract";
// Runtime values come from the subpath: the package root re-exports server
// modules the browser bundle can't resolve.
import {
  COURSELIT_PERMISSION_GROUPS,
  COURSELIT_PERMISSIONS,
  type CourseLitPermission,
} from "@courselit/api-contract/team-permissions";
import type {
  ContactFilterCondition,
  ContactFilterDefinition,
  ContactFilterWithAggregator,
} from "@sendlit/email-blocks";

/**
 * The contact filter builder speaks SendLit's vocabulary (`contains`,
 * `is_not`, dates as epoch milliseconds), while CourseLit's contact list and
 * segment endpoints take a `ContactFilterSet` with readable conditions. These
 * translate between the two.
 */

/**
 * A contact's marketing email status as the admin sees it. The mailing
 * service only knows whether someone is subscribed, not whether they never
 * opted in or opted out later, so anyone not subscribed reads "Not
 * subscribed" (as on the classic product) rather than "Unsubscribed", which
 * would claim they left. Their consent history tells the two apart.
 */
export function contactSubscriptionLabel(subscribed: boolean | null | undefined) {
  return subscribed ? "Subscribed" : "Not subscribed";
}

const EMAIL_TO_COURSELIT = {
  is: "Is exactly",
  contains: "Contains",
  not_contains: "Does not contain",
} as const;
const TAG_TO_COURSELIT = { is: "Has", is_not: "Does not have" } as const;
const HAS_TO_COURSELIT = { has: "Has", not_has: "Does not have" } as const;
const COMMUNITY_TO_COURSELIT = {
  is: "Is a member",
  is_not: "Is not a member",
} as const;
const DATE_TO_COURSELIT = { before: "Before", after: "After", on: "On" } as const;

function invert<T extends Record<string, string>>(map: T): Record<string, string> {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [value, key]));
}
const EMAIL_FROM_COURSELIT = invert(EMAIL_TO_COURSELIT);
const TAG_FROM_COURSELIT = invert(TAG_TO_COURSELIT);
const DATE_FROM_COURSELIT = invert(DATE_TO_COURSELIT);
const HAS_FROM_COURSELIT = invert(HAS_TO_COURSELIT);
const COMMUNITY_FROM_COURSELIT = invert(COMMUNITY_TO_COURSELIT);

function isPermission(value: string): value is CourseLitPermission {
  return (COURSELIT_PERMISSIONS as readonly string[]).includes(value);
}

function toIsoDate(value: string): string | null {
  const date = /^\d+$/.test(value) ? new Date(Number(value)) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toCourseLitCondition(filter: ContactFilterCondition): ContactFilter | null {
  const value = (filter.value ?? "").trim();
  switch (filter.name) {
    case "email": {
      const condition =
        EMAIL_TO_COURSELIT[filter.condition as keyof typeof EMAIL_TO_COURSELIT];
      return condition && value ? { name: "email", condition, value } : null;
    }
    case "tag": {
      const condition =
        TAG_TO_COURSELIT[filter.condition as keyof typeof TAG_TO_COURSELIT];
      return condition && value ? { name: "tag", condition, value } : null;
    }
    case "subscription":
      if (value === "subscribed")
        return { name: "subscription", condition: "Subscribed" };
      if (value === "unsubscribed") {
        return { name: "subscription", condition: "Not subscribed" };
      }
      return null;
    case "signedUp":
    case "lastActive": {
      const condition =
        DATE_TO_COURSELIT[filter.condition as keyof typeof DATE_TO_COURSELIT];
      const date = toIsoDate(value);
      return condition && date
        ? { name: filter.name as "signedUp" | "lastActive", condition, value: date }
        : null;
    }
    case "product": {
      const condition =
        HAS_TO_COURSELIT[filter.condition as keyof typeof HAS_TO_COURSELIT];
      if (!condition || !value) return null;
      return {
        name: "product",
        condition,
        value,
        ...(filter.valueLabel ? { valueLabel: filter.valueLabel } : {}),
      };
    }
    case "permission": {
      const condition =
        HAS_TO_COURSELIT[filter.condition as keyof typeof HAS_TO_COURSELIT];
      return condition && isPermission(value)
        ? { name: "permission", condition, value }
        : null;
    }
    case "community": {
      const condition =
        COMMUNITY_TO_COURSELIT[
          filter.condition as keyof typeof COMMUNITY_TO_COURSELIT
        ];
      return condition ? { name: "community", condition } : null;
    }
    default:
      return null;
  }
}

/** The builder's filters as a `ContactFilterSet`, leaving out incomplete ones. */
export function toContactFilterSet(
  filter: ContactFilterWithAggregator,
): ContactFilterSet {
  return {
    version: 1,
    aggregator: filter.aggregator,
    filters: filter.filters.flatMap((item) => toCourseLitCondition(item) ?? []),
  };
}

/** A saved `ContactFilterSet` (e.g. a segment's) in the builder's vocabulary. */
export function fromContactFilterSet(
  filter: ContactFilterSet,
): ContactFilterWithAggregator {
  return {
    aggregator: filter.aggregator,
    filters: filter.filters.flatMap((item): ContactFilterCondition[] => {
      switch (item.name) {
        case "email":
          return [
            {
              name: "email",
              condition: EMAIL_FROM_COURSELIT[item.condition]!,
              value: item.value,
            },
          ];
        case "tag":
          return [
            {
              name: "tag",
              condition: TAG_FROM_COURSELIT[item.condition]!,
              value: item.value,
            },
          ];
        case "subscription":
          return [
            {
              name: "subscription",
              condition: "is",
              value: item.condition === "Subscribed" ? "subscribed" : "unsubscribed",
            },
          ];
        case "signedUp":
        case "lastActive": {
          const time = new Date(item.value).getTime();
          if (Number.isNaN(time)) return [];
          return [
            {
              name: item.name,
              condition: DATE_FROM_COURSELIT[item.condition]!,
              value: String(time),
            },
          ];
        }
        case "product":
          return [
            {
              name: "product",
              condition: HAS_FROM_COURSELIT[item.condition]!,
              value: item.value,
              ...(item.valueLabel ? { valueLabel: item.valueLabel } : {}),
            },
          ];
        case "permission":
          return [
            {
              name: "permission",
              condition: HAS_FROM_COURSELIT[item.condition]!,
              value: item.value,
            },
          ];
        case "community":
          return [
            {
              name: "community",
              condition: COMMUNITY_FROM_COURSELIT[item.condition]!,
              value: "true",
            },
          ];
        default:
          return [];
      }
    }),
  };
}

/**
 * The builder's filters as the audience of a broadcast or sequence. Throws on
 * a condition that can't be saved: leaving it out would widen the audience.
 */
export function toAudienceFilterSet(
  filter: ContactFilterWithAggregator,
): ContactFilterSet {
  const set = toContactFilterSet(filter);
  if (set.filters.length !== filter.filters.length) {
    throw new Error("Complete or remove the unfinished audience conditions first.");
  }
  return set;
}

/**
 * A broadcast's or sequence's audience in the builder's vocabulary. The API
 * returns an audience CourseLit can't represent as it is stored (without a
 * `version`); it is kept as it is, so none of its conditions disappear.
 */
export function fromAudienceFilter(
  filter: ContactFilterSet | ContactFilterWithAggregator,
): ContactFilterWithAggregator {
  return "version" in filter ? fromContactFilterSet(filter) : filter;
}

/**
 * An exclusion as the recipient count takes it: null when it excludes nobody.
 * `counted` is false when CourseLit can't represent one of its conditions;
 * counting with only the others would give a wrong number.
 */
export function countableExclusion(exclusion: ContactFilterWithAggregator): {
  filter: ContactFilterSet | null;
  counted: boolean;
} {
  const filter = toContactFilterSet(exclusion);
  if (filter.filters.length !== exclusion.filters.length) {
    return { filter: null, counted: false };
  }
  return { filter: filter.filters.length > 0 ? filter : null, counted: true };
}

export type FilterProductOption = { id: string; title: string };

const HAS_CONDITIONS = [
  { value: "has", label: "has access to" },
  { value: "not_has", label: "does not have access to" },
];

const DATE_CONDITIONS = [
  { value: "before", label: "before" },
  { value: "after", label: "after" },
  { value: "on", label: "on" },
];

/** Every permission, grouped as the team settings list them. */
export function permissionFilterOptions(): { value: string; label: string }[] {
  return COURSELIT_PERMISSION_GROUPS.flatMap((group) =>
    group.permissions.map((permission) => ({ value: permission, label: permission })),
  );
}

/**
 * The filters the contact filter builder offers: the contact's email, tags,
 * subscription and dates, plus the products they can access, their community
 * membership and their team permissions.
 */
export function buildContactFilterDefinitions(
  products: readonly FilterProductOption[],
): ContactFilterDefinition[] {
  return [
    {
      name: "email",
      label: "Email",
      conditions: [
        { value: "is", label: "is exactly" },
        { value: "contains", label: "contains" },
        { value: "not_contains", label: "does not contain" },
      ],
      valueInput: {
        type: "text",
        label: "Email value",
        placeholder: "e.g. @gmail.com",
      },
    },
    {
      name: "tag",
      label: "Tag",
      conditions: [
        { value: "is", label: "has" },
        { value: "is_not", label: "does not have" },
      ],
      valueInput: { type: "text", label: "Tag value", placeholder: "e.g. customers" },
    },
    {
      name: "subscription",
      label: "Subscription",
      conditions: [{ value: "is", label: "is" }],
      valueInput: {
        type: "select",
        label: "Subscription status",
        options: [
          { value: "subscribed", label: "Subscribed" },
          { value: "unsubscribed", label: contactSubscriptionLabel(false) },
        ],
      },
    },
    {
      name: "product",
      label: "Product",
      conditions: HAS_CONDITIONS,
      valueInput: {
        type: "select",
        label: "Product",
        placeholder: products.length > 0 ? "Select a product" : "No products yet",
        options: products.map((product) => ({
          value: product.id,
          label: product.title,
        })),
      },
    },
    {
      name: "community",
      label: "Community",
      conditions: [
        { value: "is", label: "is a member" },
        { value: "is_not", label: "is not a member" },
      ],
      valueInput: { type: "none" },
    },
    {
      name: "lastActive",
      label: "Last active",
      conditions: DATE_CONDITIONS,
      valueInput: {
        type: "date",
        label: "Last active date",
        dateValueFormat: "timestamp",
      },
    },
    {
      name: "signedUp",
      label: "Signed up",
      conditions: DATE_CONDITIONS,
      valueInput: {
        type: "date",
        label: "Signup date",
        dateValueFormat: "timestamp",
      },
    },
    {
      name: "permission",
      label: "Permission",
      conditions: [
        { value: "has", label: "has" },
        { value: "not_has", label: "does not have" },
      ],
      valueInput: {
        type: "select",
        label: "Permission",
        placeholder: "Select a permission",
        options: permissionFilterOptions(),
      },
    },
  ];
}
