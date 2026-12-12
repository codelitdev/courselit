import { describe, expect, it } from "bun:test";
import { audienceNote, subscribedAudience } from "./broadcast-audience";

const tag = { name: "tag" as const, condition: "Has" as const, value: "vip" };
const product = { name: "product" as const, condition: "Has" as const, value: "prd_1" };
const subscribed = { name: "subscription" as const, condition: "Subscribed" as const };

describe("subscribedAudience (#1112)", () => {
  it("narrows everyone, one condition, or all conditions to subscribed contacts", () => {
    expect(subscribedAudience({ version: 1, aggregator: "or", filters: [] })).toEqual({
      version: 1,
      aggregator: "and",
      filters: [subscribed],
    });
    expect(
      subscribedAudience({ version: 1, aggregator: "or", filters: [tag] })?.filters,
    ).toEqual([tag, subscribed]);
    expect(
      subscribedAudience({ version: 1, aggregator: "and", filters: [tag, product] }),
    ).toEqual({ version: 1, aggregator: "and", filters: [tag, product, subscribed] });
  });

  it("can't narrow any of several conditions", () => {
    expect(
      subscribedAudience({ version: 1, aggregator: "or", filters: [tag, product] }),
    ).toBeNull();
  });
});

describe("audienceNote", () => {
  it("says how many matching contacts won't get it", () => {
    expect(audienceNote(9, 0)).toBe(
      "9 matching contacts aren't subscribed and won't get it.",
    );
    expect(audienceNote(6, 5)).toBe(
      "1 matching contact isn't subscribed and won't get it.",
    );
  });

  it("says nothing when everyone matching is subscribed, or nobody matches", () => {
    expect(audienceNote(6, 6)).toBeNull();
    expect(audienceNote(0, 0)).toBeNull();
    expect(audienceNote(null, null)).toBeNull();
  });

  it("says only subscribed contacts get it when that couldn't be counted", () => {
    expect(audienceNote(4, null)).toBe("Only subscribed contacts get it.");
  });
});
