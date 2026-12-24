import { describe, expect, it } from "bun:test";
import type { ContactFilterSet } from "@courselit/api-contract";
import type { ContactFilterWithAggregator } from "@sendlit/email-blocks";
import {
  buildContactFilterDefinitions,
  contactSubscriptionLabel,
  countableExclusion,
  fromAudienceFilter,
  fromContactFilterSet,
  permissionFilterOptions,
  toAudienceFilterSet,
  toContactFilterSet,
} from "./contact-filters";

const DAY = "2026-03-01T00:00:00.000Z";
const DAY_MS = String(new Date(DAY).getTime());

function builder(
  ...filters: ContactFilterWithAggregator["filters"]
): ContactFilterWithAggregator {
  return { aggregator: "and", filters };
}

describe("toContactFilterSet", () => {
  it("translates every filter the builder offers", () => {
    const set = toContactFilterSet(
      builder(
        { name: "email", condition: "contains", value: "@gmail.com" },
        { name: "tag", condition: "is_not", value: "churned" },
        { name: "subscription", condition: "is", value: "subscribed" },
        { name: "subscription", condition: "is", value: "unsubscribed" },
        { name: "signedUp", condition: "before", value: DAY_MS },
        { name: "lastActive", condition: "after", value: DAY_MS },
        { name: "lastActive", condition: "on", value: DAY },
        { name: "product", condition: "has", value: "prd_1", valueLabel: "Intro" },
        { name: "product", condition: "not_has", value: "prd_2" },
        { name: "community", condition: "is", value: "true" },
        { name: "community", condition: "is_not", value: "true" },
        { name: "permission", condition: "has", value: "contacts:write" },
        { name: "permission", condition: "not_has", value: "billing:read" },
      ),
    );
    expect(set).toEqual({
      version: 1,
      aggregator: "and",
      filters: [
        { name: "email", condition: "Contains", value: "@gmail.com" },
        { name: "tag", condition: "Does not have", value: "churned" },
        { name: "subscription", condition: "Subscribed" },
        { name: "subscription", condition: "Not subscribed" },
        { name: "signedUp", condition: "Before", value: DAY },
        { name: "lastActive", condition: "After", value: DAY },
        { name: "lastActive", condition: "On", value: DAY },
        { name: "product", condition: "Has", value: "prd_1", valueLabel: "Intro" },
        { name: "product", condition: "Does not have", value: "prd_2" },
        { name: "community", condition: "Is a member" },
        { name: "community", condition: "Is not a member" },
        { name: "permission", condition: "Has", value: "contacts:write" },
        { name: "permission", condition: "Does not have", value: "billing:read" },
      ],
    });
  });

  it("leaves out incomplete or unknown filters", () => {
    const set = toContactFilterSet(
      builder(
        { name: "product", condition: "has", value: "" },
        { name: "product", condition: "maybe", value: "prd_1" },
        { name: "permission", condition: "has", value: "not:a-permission" },
        { name: "permission", condition: "maybe", value: "contacts:read" },
        { name: "community", condition: "maybe", value: "true" },
        { name: "lastActive", condition: "after", value: "not a date" },
        { name: "lastActive", condition: "within", value: DAY_MS },
        { name: "customField", condition: "is", value: "x" },
      ),
    );
    expect(set.filters).toEqual([]);
  });
});

describe("fromContactFilterSet", () => {
  it("round-trips the product, community, last active and permission filters", () => {
    const set: ContactFilterSet = {
      version: 1,
      aggregator: "or",
      filters: [
        { name: "product", condition: "Has", value: "prd_1", valueLabel: "Intro" },
        { name: "product", condition: "Does not have", value: "prd_2" },
        { name: "community", condition: "Is a member" },
        { name: "community", condition: "Is not a member" },
        { name: "lastActive", condition: "Before", value: DAY },
        { name: "permission", condition: "Has", value: "contacts:write" },
        { name: "permission", condition: "Does not have", value: "billing:read" },
      ],
    };
    const shown = fromContactFilterSet(set);
    expect(shown.filters).toEqual([
      { name: "product", condition: "has", value: "prd_1", valueLabel: "Intro" },
      { name: "product", condition: "not_has", value: "prd_2" },
      { name: "community", condition: "is", value: "true" },
      { name: "community", condition: "is_not", value: "true" },
      { name: "lastActive", condition: "before", value: DAY_MS },
      { name: "permission", condition: "has", value: "contacts:write" },
      { name: "permission", condition: "not_has", value: "billing:read" },
    ]);
    expect(toContactFilterSet(shown)).toEqual(set);
  });

  it("round-trips email, tag, subscription and signed up filters and skips bad dates", () => {
    const set: ContactFilterSet = {
      version: 1,
      aggregator: "and",
      filters: [
        { name: "email", condition: "Is exactly", value: "a@b.co" },
        { name: "tag", condition: "Has", value: "vip" },
        { name: "subscription", condition: "Subscribed" },
        { name: "subscription", condition: "Not subscribed" },
        { name: "signedUp", condition: "On", value: DAY },
      ],
    };
    expect(toContactFilterSet(fromContactFilterSet(set))).toEqual(set);
    expect(
      fromContactFilterSet({
        version: 1,
        aggregator: "or",
        filters: [{ name: "lastActive", condition: "On", value: "nope" }],
      }).filters,
    ).toEqual([]);
  });
});

describe("audience filters (broadcasts and sequences)", () => {
  it("saves and shows an audience in the contact filter format", () => {
    const shown = builder(
      { name: "email", condition: "contains", value: "@x.co" },
      { name: "product", condition: "has", value: "prd_1", valueLabel: "Intro" },
      { name: "signedUp", condition: "before", value: DAY_MS },
    );
    const set = toAudienceFilterSet(shown);
    expect(set).toEqual(toContactFilterSet(shown));
    expect(fromAudienceFilter(set)).toEqual(shown);
  });

  it("refuses to save an unfinished condition instead of widening the audience", () => {
    expect(() =>
      toAudienceFilterSet(builder({ name: "product", condition: "has", value: "" })),
    ).toThrow("unfinished audience conditions");
  });

  it("keeps an audience it can't represent as it is", () => {
    const other = builder({
      name: "customField",
      key: "plan.tier",
      condition: "is",
      value: "pro",
    });
    expect(fromAudienceFilter(other)).toEqual(other);
    expect(() => toAudienceFilterSet(other)).toThrow();
  });
});

describe("countableExclusion", () => {
  it("passes an exclusion on, and nothing when it excludes nobody", () => {
    expect(
      countableExclusion(builder({ name: "tag", condition: "is", value: "churned" })),
    ).toEqual({
      filter: {
        version: 1,
        aggregator: "and",
        filters: [{ name: "tag", condition: "Has", value: "churned" }],
      },
      counted: true,
    });
    expect(countableExclusion(builder())).toEqual({ filter: null, counted: true });
  });

  it("doesn't count with part of an exclusion it can't represent", () => {
    expect(
      countableExclusion(
        builder(
          { name: "tag", condition: "is", value: "churned" },
          { name: "customField", condition: "is", value: "pro" },
        ),
      ),
    ).toEqual({ filter: null, counted: false });
  });
});

describe("buildContactFilterDefinitions", () => {
  it("offers email, tag, subscription, product, community, last active, signed up and permission", () => {
    const definitions = buildContactFilterDefinitions([
      { id: "prd_1", title: "Intro" },
    ]);
    expect(definitions.map((definition) => definition.name)).toEqual([
      "email",
      "tag",
      "subscription",
      "product",
      "community",
      "lastActive",
      "signedUp",
      "permission",
    ]);
    const product = definitions.find((definition) => definition.name === "product");
    expect(product?.valueInput?.options).toEqual([{ value: "prd_1", label: "Intro" }]);
    expect(product?.valueInput?.placeholder).toBe("Select a product");
    expect(product?.conditions.map((condition) => condition.value)).toEqual([
      "has",
      "not_has",
    ]);
    const community = definitions.find((definition) => definition.name === "community");
    expect(community?.valueInput?.type).toBe("none");
  });

  it("says so when the school has no products", () => {
    const product = buildContactFilterDefinitions([]).find(
      (definition) => definition.name === "product",
    );
    expect(product?.valueInput?.options).toEqual([]);
    expect(product?.valueInput?.placeholder).toBe("No products yet");
  });

  it("lists every permission once as a choice for the permission filter", () => {
    const options = permissionFilterOptions();
    const values = options.map((option) => option.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain("contacts:write");
    const permission = buildContactFilterDefinitions([]).find(
      (definition) => definition.name === "permission",
    );
    expect(permission?.valueInput?.options).toEqual(options);
  });
});

describe("contactSubscriptionLabel", () => {
  it("says Subscribed only for subscribed contacts", () => {
    expect(contactSubscriptionLabel(true)).toBe("Subscribed");
  });

  it("does not claim someone who never opted in unsubscribed", () => {
    expect(contactSubscriptionLabel(false)).toBe("Not subscribed");
    expect(contactSubscriptionLabel(undefined)).toBe("Not subscribed");
    expect(contactSubscriptionLabel(null)).toBe("Not subscribed");
  });

  it("labels the subscription filter's not-subscribed option the same way", () => {
    const subscription = buildContactFilterDefinitions([]).find((definition) => definition.name === "subscription");
    expect(subscription?.valueInput?.options).toContainEqual({
      value: "unsubscribed",
      label: "Not subscribed",
    });
  });
});
